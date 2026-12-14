import nodemailer from 'nodemailer';

const escapeHtml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

export async function sendAccountSetupEmail({
  email,
  name,
  temporaryPassword,
  setupUrl,
}: {
  email: string;
  name: string;
  temporaryPassword: string;
  setupUrl: string;
}) {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM;
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  if (!host || !from || !user || !password) {
    throw new Error('SMTP_NOT_CONFIGURED');
  }
  const fromName = from.match(/^\s*"?([^"<]+?)"?\s*<[^<>]+>\s*$/)?.[1].trim();

  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user, pass: password },
  });

  const safeName = escapeHtml(name);
  const safeUrl = escapeHtml(setupUrl);
  await transporter.sendMail({
    from: fromName ? { name: fromName, address: user } : user,
    to: email,
    subject: 'Votre compte Org’atelier',
    text: `Bonjour ${name},\n\nVotre compte Org’atelier est prêt.\n\nMot de passe temporaire : ${temporaryPassword}\n\nChoisissez votre mot de passe permanent dans les prochaines 24 heures : ${setupUrl}\n\nSi vous n’attendiez pas ce message, ignorez-le.`,
    html: `<p>Bonjour ${safeName},</p><p>Votre compte Org’atelier est prêt.</p><p><strong>Mot de passe temporaire :</strong> ${escapeHtml(temporaryPassword)}</p><p>Choisissez votre mot de passe permanent dans les prochaines 24 heures :</p><p><a href="${safeUrl}">Définir mon mot de passe</a></p><p>Si vous n’attendiez pas ce message, ignorez-le.</p>`,
  });
}

export async function sendPlanningOverrideEmail({
  email,
  name,
  date,
  period,
  space,
  outcome,
}: {
  email: string;
  name: string;
  date: string;
  period: 'morning' | 'afternoon';
  space: 'wood' | 'metal';
  outcome: 'overridden' | 'removed';
}) {
  const host = process.env.SMTP_HOST;
  const from = process.env.SMTP_FROM;
  const user = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  if (!host || !from || !user || !password) {
    throw new Error('SMTP_NOT_CONFIGURED');
  }
  const fromName = from.match(/^\s*"?([^"<]+?)"?\s*<[^<>]+>\s*$/)?.[1].trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user, pass: password },
  });
  const periodLabel = period === 'morning' ? 'le matin' : 'l’après-midi';
  const spaceLabel = space === 'wood' ? 'bois' : 'métal';
  const removed = outcome === 'removed';
  const subject = removed
    ? 'Désinscription du créneau Org’atelier'
    : 'Capacité de votre créneau Org’atelier dépassée';
  const message = removed
    ? 'Vous avez été désinscrit de ce créneau par un administrateur.'
    : 'Un administrateur a forcé la capacité de ce créneau. Votre inscription est maintenue malgré le dépassement de capacité.';

  await transporter.sendMail({
    from: fromName ? { name: fromName, address: user } : user,
    to: email,
    subject,
    text: `Bonjour ${name},\n\n${message}\n\nCréneau ${spaceLabel}, ${periodLabel} le ${date}.\n\nL’équipe Org’atelier`,
    html: `<p>Bonjour ${escapeHtml(name)},</p><p>${message}</p><p>Créneau <strong>${spaceLabel}</strong>, <strong>${periodLabel}</strong> le <strong>${escapeHtml(date)}</strong>.</p><p>L’équipe Org’atelier</p>`,
  });
}