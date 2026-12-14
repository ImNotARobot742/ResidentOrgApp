import express, { Request, Response } from 'express';
import { randomBytes } from 'crypto';
import { getAsync, allAsync, runAsync, withTransaction, isPostgres, isUniqueConstraintError } from './db.js';
import { AuthUser, requireAuth, requireRole, clearSessionCookie, getSessionToken, setSessionCookie } from './auth.js';
import { hashPassword, hashSessionToken, verifyPassword } from './passwords.js';
import { sendAccountSetupEmail, sendPlanningOverrideEmail } from './email.js';

const router = express.Router();
const accountRoles = ['artisan', 'institut'] as const;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const accountFromBody = (body: any) => {
  const firstName = typeof body.firstName === 'string' ? body.firstName.trim() : '';
  const lastName = typeof body.lastName === 'string' ? body.lastName.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const role = body.role;
  const color = typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#64748B';
  const profilePicture = typeof body.profilePicture === 'string' && body.profilePicture.trim()
    ? body.profilePicture.trim()
    : null;
  return { firstName, lastName, email, role, color, profilePicture };
};

const validPicture = (value: string | null) => (
  value === null || value.length <= 500_000 && (
    /^https?:\/\//i.test(value) || /^data:image\/(png|jpeg|webp|gif);base64,/i.test(value)
  )
);

const selectPublicAccount = `SELECT id, name, firstName, lastName, email, role, profilePicture, color FROM users`;

type PlanningPeriod = 'morning' | 'afternoon';
type PlanningSpace = 'wood' | 'metal';
type PlanningRegistration = {
  id: number;
  userId: number;
  userName: string;
  color: string;
  note: string | null;
  peopleCount: number;
};
type PlanningDay = {
  date: string;
  morning: { wood: PlanningRegistration[]; metal: PlanningRegistration[] };
  afternoon: { wood: PlanningRegistration[]; metal: PlanningRegistration[] };
};
type PlanningRegistrationRow = PlanningRegistration & {
  date: string;
  period: PlanningPeriod;
  space: PlanningSpace;
};

const validPlanningDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const recordPlanningAttendance = (userId: number, date: string, period: PlanningPeriod) => (
  runAsync(
    `INSERT INTO attendance (userId, date, present, plannedMorning, plannedAfternoon)
     VALUES (?, ?, FALSE, ?, ?)
     ON CONFLICT (userId, date) DO UPDATE SET
       plannedMorning = attendance.plannedMorning OR excluded.plannedMorning,
       plannedAfternoon = attendance.plannedAfternoon OR excluded.plannedAfternoon`,
    [userId, date, period === 'morning', period === 'afternoon']
  )
);

// ============= AUTHENTICATION =============

router.post('/auth/login', async (req: Request, res: Response) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!emailPattern.test(email) || !password) {
    res.status(400).json({ error: 'Adresse courriel ou mot de passe invalide.' });
    return;
  }

  try {
    const account = await getAsync('SELECT * FROM users WHERE LOWER(email) = LOWER(?)', [email]);
    if (!account || !await verifyPassword(password, account.passwordHash)) {
      res.status(401).json({ error: 'Adresse courriel ou mot de passe incorrect.' });
      return;
    }

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await runAsync('INSERT INTO sessions (tokenHash, userId, expiresAt) VALUES (?, ?, ?)', [hashSessionToken(token), account.id, expiresAt]);
    setSessionCookie(res, token);
    const { passwordHash: _passwordHash, ...safeAccount } = account;
    res.json(safeAccount);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/auth/logout', async (req: Request, res: Response) => {
  const token = getSessionToken(req);
  if (token) await runAsync('DELETE FROM sessions WHERE tokenHash = ?', [hashSessionToken(token)]).catch(() => undefined);
  clearSessionCookie(res);
  res.json({ success: true });
});

router.post('/auth/set-password', async (req: Request, res: Response) => {
  const token = typeof req.body.token === 'string' ? req.body.token : '';
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const confirmPassword = typeof req.body.confirmPassword === 'string' ? req.body.confirmPassword : '';
  if (!/^[a-f0-9]{64}$/i.test(token) || password.length < 10 || password !== confirmPassword) {
    res.status(400).json({ error: 'Vérifiez le lien et saisissez deux fois le même mot de passe (10 caractères minimum).' });
    return;
  }

  const passwordHash = await hashPassword(password);
  const tokenHash = hashSessionToken(token);
  const now = new Date().toISOString();
  try {
    const setupToken = await withTransaction(async () => {
      const validToken = await getAsync(
        'SELECT userId FROM password_setup_tokens WHERE tokenHash = ? AND usedAt IS NULL AND expiresAt > ?',
        [tokenHash, now]
      );
      if (!validToken) return null;

      await runAsync('UPDATE users SET passwordHash = ? WHERE id = ?', [passwordHash, validToken.userId]);
      await runAsync('UPDATE password_setup_tokens SET usedAt = ? WHERE tokenHash = ?', [now, tokenHash]);
      await runAsync('DELETE FROM sessions WHERE userId = ?', [validToken.userId]);
      return validToken;
    });
    if (!setupToken) {
      res.status(400).json({ error: 'Ce lien est invalide ou expiré.' });
      return;
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.use(requireAuth);

router.get('/auth/me', (req: Request, res: Response) => {
  res.json(req.authUser);
});

router.patch('/auth/profile', async (req: Request, res: Response) => {
  const profilePicture = typeof req.body.profilePicture === 'string' && req.body.profilePicture.trim()
    ? req.body.profilePicture.trim()
    : null;
  if (!req.authUser || !validPicture(profilePicture)) {
    res.status(400).json({ error: 'Image de profil invalide.' });
    return;
  }

  try {
    await runAsync('UPDATE users SET profilePicture = ? WHERE id = ?', [profilePicture, req.authUser.id]);
    const updated = await getAsync(`${selectPublicAccount} WHERE id = ?`, [req.authUser.id]) as AuthUser;
    req.authUser = updated;
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

// ============= ADMIN ACCOUNT MANAGEMENT =============

router.get('/admin/users', requireRole('admin'), async (_req: Request, res: Response) => {
  try {
    res.json(await allAsync(`${selectPublicAccount} ORDER BY lastName, firstName`));
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/admin/users', requireRole('admin'), async (req: Request, res: Response) => {
  const account = accountFromBody(req.body);
  if (!account.firstName || !account.lastName || !emailPattern.test(account.email) ||
      !accountRoles.includes(account.role)) {
    res.status(400).json({ error: 'Informations de compte invalides. Seuls les comptes artisan et institut peuvent être créés.' });
    return;
  }

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD ||
      !process.env.SMTP_FROM || !process.env.APP_BASE_URL) {
    res.status(503).json({ error: 'L’envoi de courriels n’est pas configuré sur le serveur.' });
    return;
  }

  let userId: number | undefined;
  try {
    const temporaryPassword = randomBytes(18).toString('base64url');
    const setupToken = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const result = await runAsync(
      `INSERT INTO users (name, firstName, lastName, email, passwordHash, role, profilePicture, color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [`${account.firstName} ${account.lastName}`, account.firstName, account.lastName,
        account.email, await hashPassword(temporaryPassword), account.role, null, account.color]
    );
    userId = result.lastID;
    await runAsync(
      'INSERT INTO password_setup_tokens (tokenHash, userId, expiresAt) VALUES (?, ?, ?)',
      [hashSessionToken(setupToken), userId, expiresAt]
    );
    const baseUrl = process.env.APP_BASE_URL!.replace(/\/$/, '');
    await sendAccountSetupEmail({
      email: account.email,
      name: `${account.firstName} ${account.lastName}`,
      temporaryPassword,
      setupUrl: `${baseUrl}/set-password?token=${setupToken}`,
    });
    res.status(201).json({ success: true, emailSent: true });
  } catch (err: any) {
    if (userId !== undefined) await runAsync('DELETE FROM users WHERE id = ?', [userId]).catch(() => undefined);
    const status = isUniqueConstraintError(err) ? 409 : 502;
    res.status(status).json({ error: status === 409 ? 'Cette adresse courriel est déjà utilisée.' : 'Le compte n’a pas été créé car le courriel n’a pas pu être envoyé.' });
  }
});

router.post('/admin/users/:id/regenerate-password', requireRole('admin'), async (req: Request, res: Response) => {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD ||
      !process.env.SMTP_FROM || !process.env.APP_BASE_URL) {
    res.status(503).json({ error: 'L’envoi de courriels n’est pas configuré sur le serveur.' });
    return;
  }

  const target = await getAsync('SELECT id, name, email FROM users WHERE id = ?', [req.params.id]);
  if (!target) {
    res.status(404).json({ error: 'Compte introuvable.' });
    return;
  }

  const temporaryPassword = randomBytes(18).toString('base64url');
  const setupToken = randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(setupToken);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  try {
    await withTransaction(async () => {
      await runAsync('UPDATE users SET passwordHash = ? WHERE id = ?', [await hashPassword(temporaryPassword), target.id]);
      await runAsync('DELETE FROM password_setup_tokens WHERE userId = ?', [target.id]);
      await runAsync(
        'INSERT INTO password_setup_tokens (tokenHash, userId, expiresAt) VALUES (?, ?, ?)',
        [tokenHash, target.id, expiresAt]
      );
      const baseUrl = process.env.APP_BASE_URL!.replace(/\/$/, '');
      await sendAccountSetupEmail({
        email: target.email,
        name: target.name,
        temporaryPassword,
        setupUrl: `${baseUrl}/set-password?token=${setupToken}`,
      });
      await runAsync('DELETE FROM sessions WHERE userId = ?', [target.id]);
    });
    res.json({ success: true, emailSent: true });
  } catch {
    res.status(502).json({ error: 'Le mot de passe n’a pas été régénéré car le courriel n’a pas pu être envoyé.' });
  }
});

router.patch('/admin/users/:id', requireRole('admin'), async (req: Request, res: Response) => {
  const account = accountFromBody(req.body);
    if (!account.firstName || !account.lastName || !emailPattern.test(account.email) ||
      ![...accountRoles, 'admin'].includes(account.role) || !validPicture(account.profilePicture)) {
    res.status(400).json({ error: 'Informations de compte invalides.' });
    return;
  }

  try {
    const target = await getAsync('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
    if (!target) {
      res.status(404).json({ error: 'Compte introuvable.' });
      return;
    }
    if (target.role === 'admin' && account.role !== 'admin') {
      res.status(409).json({ error: 'Le compte admin unique ne peut pas être rétrogradé.' });
      return;
    }
    if (target.role !== 'admin' && account.role === 'admin') {
      res.status(409).json({ error: 'Il existe déjà un compte admin. Un autre compte ne peut pas être promu admin.' });
      return;
    }
    await runAsync(
      `UPDATE users SET name = ?, firstName = ?, lastName = ?, email = ?, role = ?, profilePicture = ?, color = ?
       WHERE id = ?`,
      [`${account.firstName} ${account.lastName}`, account.firstName, account.lastName,
        account.email, account.role, account.profilePicture, account.color, req.params.id]
    );
    res.json(await getAsync(`${selectPublicAccount} WHERE id = ?`, [req.params.id]));
  } catch (err: any) {
    res.status(isUniqueConstraintError(err) ? 409 : 500).json({ error: (err as Error).message });
  }
});

router.delete('/admin/users/:id', requireRole('admin'), async (req: Request, res: Response) => {
  try {
    const target = await getAsync('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
    if (!target) {
      res.status(404).json({ error: 'Compte introuvable.' });
      return;
    }
    if (target.role === 'admin') {
      const { count } = await getAsync("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'");
      if (count <= 1) {
        res.status(409).json({ error: 'Le dernier compte admin ne peut pas être supprimé.' });
        return;
      }
    }
    await runAsync('DELETE FROM users WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

// ============= DAILY PLANNING =============

router.get('/planning', async (req: Request, res: Response) => {
  const month = req.query.month;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    res.status(400).json({ error: 'Le mois doit être au format AAAA-MM.' });
    return;
  }

  try {
    const rows = await allAsync(
      `SELECT pr.id, pr.userId, pr.date, pr.period, pr.space, pr.note, pr.peopleCount,
              u.name AS userName, u.color
       FROM planning_registrations pr
       JOIN users u ON u.id = pr.userId
       WHERE pr.date LIKE ?
       ORDER BY pr.date, pr.period, pr.space, u.name`,
      [`${month}%`]
    ) as PlanningRegistrationRow[];

    const days = new Map<string, PlanningDay>();
    const [year, monthNumber] = month.split('-').map(Number);
    const daysInMonth = new Date(year, monthNumber, 0).getDate();
    for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber += 1) {
      const date = `${month}-${String(dayNumber).padStart(2, '0')}`;
      days.set(date, {
        date,
        morning: { wood: [], metal: [] },
        afternoon: { wood: [], metal: [] },
      });
    }

    for (const row of rows) {
      const day = days.get(row.date);
      if (day) {
        day[row.period][row.space].push({
          id: row.id,
          userId: row.userId,
          userName: row.userName,
          color: row.color,
          note: row.note,
          peopleCount: row.peopleCount,
        });
      }
    }

    res.json([...days.values()]);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/planning/registrations', async (req: Request, res: Response) => {
  const { date, period, space } = req.body;
  const userId = req.authUser?.id;
  const peopleCount = Number(req.body.peopleCount ?? 1);
  const override = req.body.override === true;
  const removeRegistrationIds = req.body.removeRegistrationIds ?? [];
  const validRemovalIds = Array.isArray(removeRegistrationIds) &&
    removeRegistrationIds.every((id) => Number.isInteger(id) && id > 0) &&
    new Set(removeRegistrationIds).size === removeRegistrationIds.length;
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  if (!userId || !validPlanningDate(date) || !Number.isInteger(peopleCount) || peopleCount < 1 || peopleCount > 3 ||
      (req.authUser?.role === 'artisan' && peopleCount !== 1) ||
      !validRemovalIds ||
      (req.body.override !== undefined && typeof req.body.override !== 'boolean') ||
      !['morning', 'afternoon'].includes(period) || !['wood', 'metal'].includes(space) || note.length > 300) {
    res.status(400).json({ error: 'Inscription invalide.' });
    return;
  }
  if (override && req.authUser?.role !== 'admin') {
    res.status(403).json({ error: 'Seul un administrateur peut forcer la capacité.' });
    return;
  }
  if (removeRegistrationIds.length && !override) {
    res.status(403).json({ error: 'Une désinscription forcée nécessite une dérogation administrateur.' });
    return;
  }

  try {
    const result = await withTransaction(async () => {
      const existing = await getAsync(
        'SELECT id FROM planning_registrations WHERE userId = ? AND date = ? AND period = ? AND space = ?',
        [userId, date, period, space]
      );
      if (existing) return { error: 'Vous êtes déjà inscrit à cet espace.' };

      const kickedUsers = removeRegistrationIds.length
        ? await allAsync(
          `SELECT pr.id, u.email, u.name
           FROM planning_registrations pr
           JOIN users u ON u.id = pr.userId
           WHERE pr.id IN (${removeRegistrationIds.map(() => '?').join(',')})
             AND pr.date = ? AND pr.period = ? AND pr.space = ?`,
          [...removeRegistrationIds, date, period, space]
        ) as { id: number; email: string; name: string }[]
        : [];
      if (kickedUsers.length !== removeRegistrationIds.length) {
        return { error: 'Une ou plusieurs inscriptions à désinscrire sont introuvables dans ce créneau.' };
      }
      if (removeRegistrationIds.length) {
        await runAsync(
          `DELETE FROM planning_registrations
           WHERE id IN (${removeRegistrationIds.map(() => '?').join(',')})
             AND date = ? AND period = ? AND space = ?`,
          [...removeRegistrationIds, date, period, space]
        );
      }

      const { count } = await getAsync(
        'SELECT COALESCE(SUM(peopleCount), 0) AS count FROM planning_registrations WHERE date = ? AND period = ? AND space = ?',
        [date, period, space]
      );
      const overridden = count + peopleCount > 3;
      if (overridden && !override) return { error: 'Cet espace est déjà complet pour cette période.' };

      const affectedUsers = overridden
        ? await allAsync(
          `SELECT u.email, u.name
           FROM planning_registrations pr
           JOIN users u ON u.id = pr.userId
           WHERE pr.date = ? AND pr.period = ? AND pr.space = ?`,
          [date, period, space]
        ) as { email: string; name: string }[]
        : [];

      const inserted = await runAsync(
        'INSERT INTO planning_registrations (userId, date, period, space, peopleCount, note) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, date, period, space, peopleCount, note || null]
      );
      await recordPlanningAttendance(userId, date, period);
      return { id: inserted.lastID, overridden, affectedUsers, kickedUsers };
    });
    if ('error' in result) {
      res.status(409).json({ error: result.error });
      return;
    }
    let notificationsSent = true;
    const notifications = await Promise.allSettled([
      ...result.kickedUsers.map((affectedUser) =>
        sendPlanningOverrideEmail({
          email: affectedUser.email,
          name: affectedUser.name,
          date,
          period,
          space,
          outcome: 'removed',
        })
      ),
      ...result.affectedUsers.map((affectedUser) =>
        sendPlanningOverrideEmail({
          email: affectedUser.email,
          name: affectedUser.name,
          date,
          period,
          space,
          outcome: 'overridden',
        })
      ),
    ]);
    notificationsSent = notifications.every((notification) => notification.status === 'fulfilled');
    if (!notificationsSent) {
      console.error('One or more planning override notification emails could not be sent.');
    }
    res.status(201).json({
      id: result.id,
      userId,
      date,
      period,
      space,
      peopleCount,
      note: note || null,
      overridden: result.overridden,
      notificationsSent,
    });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/planning/registrations/batch', async (req: Request, res: Response) => {
  const userId = req.authUser?.id;
  const { date, slots } = req.body;
  const peopleCount = Number(req.body.peopleCount ?? 1);
  const override = req.body.override === true;
  const removeRegistrationIds = req.body.removeRegistrationIds ?? [];
  const validRemovalIds = Array.isArray(removeRegistrationIds) &&
    removeRegistrationIds.every((id) => Number.isInteger(id) && id > 0) &&
    new Set(removeRegistrationIds).size === removeRegistrationIds.length;
  const note = typeof req.body.note === 'string' ? req.body.note.trim() : '';
  const validSlots = Array.isArray(slots) && slots.length >= 1 && slots.length <= 4 &&
    slots.every((slot) => ['morning', 'afternoon'].includes(slot?.period) && ['wood', 'metal'].includes(slot?.space));
  const uniqueSlots = validSlots && new Set(slots.map((slot: any) => `${slot.period}-${slot.space}`)).size === slots.length;
  if (!userId || !validPlanningDate(date) || !validSlots || !uniqueSlots ||
      !Number.isInteger(peopleCount) || peopleCount < 1 || peopleCount > 3 ||
      (req.authUser?.role === 'artisan' && peopleCount !== 1) ||
      !validRemovalIds ||
      (req.body.override !== undefined && typeof req.body.override !== 'boolean') || note.length > 300) {
    res.status(400).json({ error: 'Sélectionnez de 1 à 4 créneaux valides et vérifiez le nombre de personnes.' });
    return;
  }
  if (override && req.authUser?.role !== 'admin') {
    res.status(403).json({ error: 'Seul un administrateur peut forcer la capacité.' });
    return;
  }
  if (removeRegistrationIds.length && !override) {
    res.status(403).json({ error: 'Une désinscription forcée nécessite une dérogation administrateur.' });
    return;
  }

  try {
    const result = await withTransaction(async () => {
      const existingBySlot = new Map<string, any>();
      const overrideNotifications: {
        email: string;
        name: string;
        period: PlanningPeriod;
        space: PlanningSpace;
      }[] = [];
      const kickedNotifications: {
        email: string;
        name: string;
        period: PlanningPeriod;
        space: PlanningSpace;
      }[] = [];
      const removedIds = new Set<number>();
      for (const slot of slots) {
        const key = `${slot.period}-${slot.space}`;
        const existing = await getAsync(
          'SELECT id, peopleCount FROM planning_registrations WHERE userId = ? AND date = ? AND period = ? AND space = ?',
          [userId, date, slot.period, slot.space]
        );
        const { count } = await getAsync(
          'SELECT COALESCE(SUM(peopleCount), 0) AS count FROM planning_registrations WHERE date = ? AND period = ? AND space = ?',
          [date, slot.period, slot.space]
        );
        const slotRemovals = removeRegistrationIds.length
          ? await allAsync(
            `SELECT pr.id, pr.peopleCount, u.email, u.name
             FROM planning_registrations pr
             JOIN users u ON u.id = pr.userId
             WHERE pr.id IN (${removeRegistrationIds.map(() => '?').join(',')})
               AND pr.date = ? AND pr.period = ? AND pr.space = ?`,
            [...removeRegistrationIds, date, slot.period, slot.space]
          ) as { id: number; peopleCount: number; email: string; name: string }[]
          : [];
        for (const removed of slotRemovals) {
          removedIds.add(removed.id);
          kickedNotifications.push({
            email: removed.email,
            name: removed.name,
            period: slot.period,
            space: slot.space,
          });
        }
        if (req.authUser?.role === 'artisan' && count >= 3) {
          return { error: `Toute la journée n’est pas disponible : le créneau ${slot.period === 'morning' ? 'du matin' : 'de l’après-midi'} en ${slot.space === 'wood' ? 'bois' : 'métal'} est complet.` };
        }
        const existingWillBeRemoved = Boolean(existing && removeRegistrationIds.includes(existing.id));
        const removedPeopleCount = slotRemovals.reduce((sum, registration) => sum + registration.peopleCount, 0);
        const availableCount = count - removedPeopleCount -
          (existingWillBeRemoved ? 0 : existing?.peopleCount ?? 0);
        const capacityExceeded = availableCount + peopleCount > 3;
        if (capacityExceeded && !override) {
          return { error: `Il n’y a pas assez de places pour ${slot.period === 'morning' ? 'le matin' : 'l’après-midi'} en ${slot.space === 'wood' ? 'bois' : 'métal'}.` };
        }
        if (capacityExceeded) {
          const affectedUsers = await allAsync(
            `SELECT u.email, u.name
             FROM planning_registrations pr
             JOIN users u ON u.id = pr.userId
             WHERE pr.date = ? AND pr.period = ? AND pr.space = ?
               AND pr.id NOT IN (${removeRegistrationIds.length ? removeRegistrationIds.map(() => '?').join(',') : '0'})`,
            removeRegistrationIds.length
              ? [date, slot.period, slot.space, ...removeRegistrationIds]
              : [date, slot.period, slot.space]
          ) as { email: string; name: string }[];
          overrideNotifications.push(...affectedUsers.map((affectedUser) => ({
            ...affectedUser,
            period: slot.period,
            space: slot.space,
          })));
        }
        existingBySlot.set(key, existingWillBeRemoved ? null : existing);
      }
      if (removedIds.size !== removeRegistrationIds.length) {
        return { error: 'Une ou plusieurs inscriptions à désinscrire sont introuvables dans les créneaux sélectionnés.' };
      }
      if (removeRegistrationIds.length) {
        await runAsync(
          `DELETE FROM planning_registrations
           WHERE id IN (${removeRegistrationIds.map(() => '?').join(',')}) AND date = ?`,
          [...removeRegistrationIds, date]
        );
      }

      const registrations = [];
      for (const slot of slots) {
        const existing = existingBySlot.get(`${slot.period}-${slot.space}`);
        if (existing) {
          await runAsync(
            'UPDATE planning_registrations SET peopleCount = ?, note = ? WHERE id = ?',
            [peopleCount, note || null, existing.id]
          );
          registrations.push({ id: existing.id, ...slot, peopleCount, note: note || null });
        } else {
          const inserted = await runAsync(
            'INSERT INTO planning_registrations (userId, date, period, space, peopleCount, note) VALUES (?, ?, ?, ?, ?, ?)',
            [userId, date, slot.period, slot.space, peopleCount, note || null]
          );
          await recordPlanningAttendance(userId, date, slot.period);
          registrations.push({ id: inserted.lastID, ...slot, peopleCount, note: note || null });
        }
      }
      return { registrations, overrideNotifications, kickedNotifications };
    });
    if ('error' in result) {
      res.status(409).json({ error: result.error });
      return;
    }
    const notifications = await Promise.allSettled([
      ...result.kickedNotifications.map((affectedUser) =>
        sendPlanningOverrideEmail({
          ...affectedUser,
          date,
          outcome: 'removed',
        })
      ),
      ...result.overrideNotifications.map((affectedUser) =>
        sendPlanningOverrideEmail({
          ...affectedUser,
          date,
          outcome: 'overridden',
        })
      ),
    ]);
    const notificationsSent = notifications.every((notification) => notification.status === 'fulfilled');
    if (!notificationsSent) {
      console.error('One or more planning override notification emails could not be sent.');
    }
    res.status(201).json({
      registrations: result.registrations,
      overridden: result.overrideNotifications.length > 0,
      notificationsSent,
    });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.put('/planning/registrations/:id', async (req: Request, res: Response) => {
  const user = req.authUser;
  const note = req.body.note;
  if (!user || typeof note !== 'string' || note.trim().length > 300) {
    res.status(400).json({ error: 'Note invalide.' });
    return;
  }

  try {
    const result = user.role === 'admin'
      ? await runAsync('UPDATE planning_registrations SET note = ? WHERE id = ?', [note.trim() || null, req.params.id])
      : await runAsync('UPDATE planning_registrations SET note = ? WHERE id = ? AND userId = ?', [note.trim() || null, req.params.id, user.id]);
    if (!result.changes) {
      res.status(404).json({ error: 'Inscription introuvable.' });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.delete('/planning/registrations/:id', async (req: Request, res: Response) => {
  const user = req.authUser!;
  try {
    const result = user.role === 'admin'
      ? await runAsync('DELETE FROM planning_registrations WHERE id = ?', [req.params.id])
      : await runAsync('DELETE FROM planning_registrations WHERE id = ? AND userId = ?', [req.params.id, user.id]);
    res.json({ success: result.changes > 0 });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

// ============= ATTENDANCE (CLOCKING) =============

const attendanceHalfDayUnits = `CASE WHEN a.present = TRUE THEN 2 ELSE
  (CASE WHEN a.plannedMorning = TRUE THEN 1 ELSE 0 END) +
  (CASE WHEN a.plannedAfternoon = TRUE THEN 1 ELSE 0 END)
END`;
const attendanceFullDays = `CAST(COALESCE(SUM(${attendanceHalfDayUnits}), 0) / 2 AS INTEGER)`;
const attendanceDatePresent = '(a.present = TRUE OR a.plannedMorning = TRUE OR a.plannedAfternoon = TRUE)';

router.get('/attendance', requireRole('admin', 'artisan', 'institut'), async (req: Request, res: Response) => {
  try {
    const month = req.query.month;
    const userId = req.authUser?.role === 'admin' ? req.query.userId : req.authUser?.id;
    let query = 'SELECT a.*, u.name, u.color FROM attendance a JOIN users u ON a.userId = u.id';
    const params: any[] = [];

    if (userId) {
      query += ' WHERE a.userId = ?';
      params.push(userId);
    }
    if (month) {
      // month format: YYYY-MM
      const monthFilter = `${month}%`;
      query += params.length ? ' AND a.date LIKE ?' : ' WHERE a.date LIKE ?';
      params.push(monthFilter);
    }

    query += ' ORDER BY a.date DESC';
    const rows = await allAsync(query, params);
    res.json(rows.map((row: any) => {
      const manualPresent = Boolean(row.present);
      const plannedMorning = Boolean(row.plannedMorning);
      const plannedAfternoon = Boolean(row.plannedAfternoon);
      return {
        ...row,
        manualPresent,
        plannedMorning,
        plannedAfternoon,
        plannedHalfDays: Number(plannedMorning) + Number(plannedAfternoon),
        present: manualPresent || plannedMorning || plannedAfternoon,
      };
    }));
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.get('/admin/attendance', requireRole('admin'), async (req: Request, res: Response) => {
  const month = req.query.month;
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    res.status(400).json({ error: 'Le mois doit être au format AAAA-MM.' });
    return;
  }

  try {
    const rows = await allAsync(
      `SELECT u.id AS userId, u.firstName, u.lastName,
              ${attendanceFullDays} AS fullDaysSpent
       FROM users u
       LEFT JOIN attendance a ON a.userId = u.id AND a.date LIKE ?
       WHERE u.role = 'artisan'
       GROUP BY u.id, u.firstName, u.lastName
       ORDER BY u.lastName, u.firstName`,
      [`${month}%`]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.get('/admin/attendance/export/:month', requireRole('admin'), async (req: Request, res: Response) => {
  const { month } = req.params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    res.status(400).json({ error: 'Le mois doit être au format AAAA-MM.' });
    return;
  }

  try {
    const rows = await allAsync(
      `SELECT u.firstName, u.lastName,
              ${attendanceFullDays} AS fullDaysSpent
       FROM users u
       LEFT JOIN attendance a ON a.userId = u.id AND a.date LIKE ?
       WHERE u.role = 'artisan'
       GROUP BY u.id, u.firstName, u.lastName
       ORDER BY u.lastName, u.firstName`,
      [`${month}%`]
    );

    const csvRows = ['Name surname,Full days spent', ...rows.map((row: any) => {
      const name = `${row.firstName} ${row.lastName}`.replace(/"/g, '""');
      return `"${name}",${row.fullDaysSpent}`;
    })];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="artisan-attendance-${month}.csv"`);
    res.send(`\uFEFF${csvRows.join('\r\n')}\r\n`);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/attendance', requireRole('admin', 'artisan', 'institut'), async (req: Request, res: Response) => {
  try {
    const userId = req.authUser?.role === 'admin' ? Number(req.body.userId) : req.authUser!.id;
    const { date, present } = req.body;
    if (!Number.isInteger(userId) || !validPlanningDate(date) || typeof present !== 'boolean') {
      res.status(400).json({ error: 'Pointage invalide.' });
      return;
    }
    await runAsync(
      'INSERT INTO attendance (userId, date, present) VALUES (?, ?, ?) ON CONFLICT (userId, date) DO UPDATE SET present = excluded.present',
      [userId, date, present]
    );
    res.json({ userId, date, present });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.get('/attendance/export/:month', requireRole('admin', 'artisan', 'institut'), async (req: Request, res: Response) => {
  try {
    const { month } = req.params; // YYYY-MM
    const monthFilter = `${month}%`;

    const presentDatesAggregate = isPostgres
      ? `STRING_AGG(CASE WHEN ${attendanceDatePresent} THEN a.date END, ',')`
      : `GROUP_CONCAT(CASE WHEN ${attendanceDatePresent} THEN a.date END)`;
    const query = `
      SELECT 
        u.name,
        ${attendanceFullDays} AS daysPresentCount,
        ${presentDatesAggregate} as presentDates
      FROM users u
      LEFT JOIN attendance a ON u.id = a.userId AND a.date LIKE ?
      GROUP BY u.id, u.name
      ORDER BY u.name
    `;

    const scopedQuery = req.authUser?.role === 'admin'
      ? query
      : query.replace('FROM users u', 'FROM users u').replace('GROUP BY u.id, u.name', 'WHERE u.id = ? GROUP BY u.id, u.name');
    const rows = await allAsync(scopedQuery, req.authUser?.role === 'admin'
      ? [monthFilter]
      : [monthFilter, req.authUser!.id]);
    
    // Format CSV
    let csv = 'Name,Days Present,Dates\n';
    rows.forEach((row: any) => {
      const dates = row.presentDates ? row.presentDates.split(',').join('; ') : '';
      csv += `"${row.name}",${row.daysPresentCount},"${dates}"\n`;
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="attendance-${month}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

// ============= TOOLS =============

router.get('/tools', async (req: Request, res: Response) => {
  try {
    const tools = await allAsync('SELECT * FROM tools WHERE listed = TRUE ORDER BY name');
    res.json(tools);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/tools', async (req: Request, res: Response) => {
  try {
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 100) {
      res.status(400).json({ error: 'Le nom de l’outil doit contenir de 1 à 100 caractères.' });
      return;
    }
    const existing = await getAsync('SELECT id, name, listed FROM tools WHERE LOWER(name) = LOWER(?)', [name]);
    if (existing?.listed) {
      res.status(400).json({ error: 'Cet outil existe déjà' });
      return;
    }
    if (existing) {
      await runAsync('UPDATE tools SET listed = TRUE WHERE id = ?', [existing.id]);
      res.json({ id: existing.id, name: existing.name, available: true, listed: true });
      return;
    }
    const result = await runAsync('INSERT INTO tools (name, available, listed) VALUES (?, TRUE, TRUE)', [name]);
    res.status(201).json({ id: result.lastID, name, available: true, listed: true });
  } catch (err: any) {
    if (isUniqueConstraintError(err)) {
      res.status(400).json({ error: 'Cet outil existe déjà' });
    } else {
      res.status(500).json({ error: err.message });
    }
  }
});

// ============= TOOL BORROWS =============

router.get('/tool-borrows', async (req: Request, res: Response) => {
  try {
    const query = `
      SELECT 
        tb.*, 
        t.name as toolName,
        u.name as userName,
        u.color
      FROM tool_borrows tb
      JOIN tools t ON tb.toolId = t.id
      JOIN users u ON tb.userId = u.id
      WHERE tb.returnDate IS NULL
      ORDER BY tb.borrowDate DESC
    `;
    const rows = await allAsync(query);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.post('/tool-borrows', requireRole('admin', 'artisan', 'institut'), async (req: Request, res: Response) => {
  try {
    const toolId = Number(req.body.toolId);
    const userId = req.authUser!.id;
    if (!Number.isInteger(toolId) || toolId < 1) {
      res.status(400).json({ error: 'Emprunt invalide.' });
      return;
    }
    const now = new Date().toISOString();
    const result = await withTransaction(async () => {
      const tool = await getAsync('SELECT id FROM tools WHERE id = ?', [toolId]);
      if (!tool) return { error: 'Outil introuvable.' };

      const activeBorrow = await getAsync(
        'SELECT id FROM tool_borrows WHERE toolId = ? AND returnDate IS NULL',
        [toolId]
      );
      if (activeBorrow) return { error: 'Cet outil est déjà emprunté.' };

      const inserted = await runAsync(
        'INSERT INTO tool_borrows (toolId, userId, borrowDate, returnDate) VALUES (?, ?, ?, NULL)',
        [toolId, userId, now]
      );
      return { id: inserted.lastID };
    });
    if ('error' in result) {
      res.status(result.error === 'Outil introuvable.' ? 404 : 409).json({ error: result.error });
      return;
    }
    res.status(201).json({ id: result.id, toolId, userId, borrowDate: now, returnDate: null });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.put('/tool-borrows/:id/return', requireRole('admin', 'artisan', 'institut'), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const now = new Date().toISOString();
    const result = req.authUser?.role === 'admin'
      ? await runAsync('UPDATE tool_borrows SET returnDate = ? WHERE id = ? AND returnDate IS NULL', [now, id])
      : await runAsync(
        'UPDATE tool_borrows SET returnDate = ? WHERE id = ? AND userId = ? AND returnDate IS NULL',
        [now, id, req.authUser!.id]
      );
    res.json({ success: result.changes > 0 });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

router.delete('/tools/:id', async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      res.status(400).json({ error: 'Outil invalide.' });
      return;
    }
    const result = await runAsync(
      `UPDATE tools
       SET listed = FALSE
       WHERE id = ? AND listed = TRUE
         AND NOT EXISTS (
           SELECT 1 FROM tool_borrows
           WHERE toolId = ? AND returnDate IS NULL
         )`,
      [id, id]
    );
    if (!result.changes) {
      const activeBorrow = await getAsync(
        'SELECT id FROM tool_borrows WHERE toolId = ? AND returnDate IS NULL',
        [id]
      );
      if (activeBorrow) {
        res.status(409).json({ error: 'Impossible de retirer un outil actuellement emprunté.' });
        return;
      }
      res.status(404).json({ error: 'Outil introuvable.' });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err });
  }
});

export default router;
