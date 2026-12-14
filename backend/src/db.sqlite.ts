import sqlite3 from 'sqlite3';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { hashPassword } from './passwords.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
const dbPath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.join(__dirname, '..', 'app.db');
const applicationTables = [
  'presence',
  'password_setup_tokens',
  'planning_registrations',
  'attendance',
  'tool_borrows',
  'sessions',
  'tools',
  'users',
];

export const db = new sqlite3.Database(dbPath);

type InitialAccount = {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  role: 'admin' | 'artisan' | 'institut';
  color?: string;
};

export const databaseReady = new Promise<void>((resolve, reject) => {
  db.once('error', reject);
  db.once('open', () => {
    console.log('Connexion à la base SQLite établie');
    initializeDatabase().then(resolve).catch(reject);
  });
});

async function initializeDatabase() {
  await runAsync(`
    CREATE TABLE IF NOT EXISTS app_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  let resetRequested = false;
  if (process.env.RESET_DATABASE_ONCE === 'true') {
    const resetMarker = await getAsync(
      "SELECT value FROM app_metadata WHERE key = 'production_reset_v1'"
    );
    if (!resetMarker) {
      if (!process.env.INITIAL_ACCOUNTS_JSON) {
        throw new Error('INITIAL_ACCOUNTS_JSON is required for a one-time database reset.');
      }
      parseInitialAccounts(process.env.INITIAL_ACCOUNTS_JSON);
      await runAsync('PRAGMA foreign_keys = OFF');
      await dropApplicationTables();
      await runAsync('PRAGMA user_version = 0');
      await runAsync('PRAGMA foreign_keys = ON');
      resetRequested = true;
    }
  }

  const { user_version: userVersion } = await getAsync('PRAGMA user_version');
  if (userVersion < 1) {
    await runAsync('PRAGMA foreign_keys = OFF');
    await dropApplicationTables();
  }

  await runAsync('PRAGMA foreign_keys = ON');

  await runAsync(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      firstName TEXT NOT NULL,
      lastName TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      passwordHash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'artisan', 'institut')),
      profilePicture TEXT,
      color TEXT NOT NULL
    )
  `);

  await runAsync(`
    CREATE TABLE IF NOT EXISTS sessions (
      tokenHash TEXT PRIMARY KEY,
      userId INTEGER NOT NULL,
      expiresAt TEXT NOT NULL,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  await runAsync(`
    CREATE TABLE IF NOT EXISTS password_setup_tokens (
      tokenHash TEXT PRIMARY KEY,
      userId INTEGER NOT NULL,
      expiresAt TEXT NOT NULL,
      usedAt TEXT,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  await runAsync(`
    CREATE TABLE IF NOT EXISTS planning_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      date TEXT NOT NULL,
      period TEXT NOT NULL CHECK (period IN ('morning', 'afternoon')),
      space TEXT NOT NULL CHECK (space IN ('wood', 'metal')),
      peopleCount INTEGER NOT NULL DEFAULT 1 CHECK (peopleCount BETWEEN 1 AND 3),
      note TEXT,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(userId, date, period, space)
    )
  `);

  await runAsync(`
    CREATE TABLE IF NOT EXISTS attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      userId INTEGER NOT NULL,
      date TEXT NOT NULL,
      present BOOLEAN NOT NULL DEFAULT TRUE,
      plannedMorning BOOLEAN NOT NULL DEFAULT FALSE,
      plannedAfternoon BOOLEAN NOT NULL DEFAULT FALSE,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE,
      UNIQUE(userId, date)
    )
  `);
  const attendanceColumns = await allAsync('PRAGMA table_info(attendance)') as { name: string }[];
  if (!attendanceColumns.some((column) => column.name === 'plannedMorning')) {
    await runAsync('ALTER TABLE attendance ADD COLUMN plannedMorning BOOLEAN NOT NULL DEFAULT FALSE');
    await runAsync(
      `INSERT INTO attendance (userId, date, present, plannedMorning)
       SELECT userId, date, FALSE,
              CASE WHEN COUNT(CASE WHEN period = 'morning' THEN 1 END) > 0 THEN TRUE ELSE FALSE END
       FROM planning_registrations
       WHERE 1 = 1
       GROUP BY userId, date
       ON CONFLICT(userId, date) DO UPDATE SET plannedMorning = excluded.plannedMorning`
    );
  }
  if (!attendanceColumns.some((column) => column.name === 'plannedAfternoon')) {
    await runAsync('ALTER TABLE attendance ADD COLUMN plannedAfternoon BOOLEAN NOT NULL DEFAULT FALSE');
    await runAsync(
      `INSERT INTO attendance (userId, date, present, plannedAfternoon)
       SELECT userId, date, FALSE,
              CASE WHEN COUNT(CASE WHEN period = 'afternoon' THEN 1 END) > 0 THEN TRUE ELSE FALSE END
       FROM planning_registrations
       WHERE 1 = 1
       GROUP BY userId, date
       ON CONFLICT(userId, date) DO UPDATE SET plannedAfternoon = excluded.plannedAfternoon`
    );
  }

  await runAsync(`
    CREATE TABLE IF NOT EXISTS tools (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      available BOOLEAN NOT NULL DEFAULT TRUE,
      listed BOOLEAN NOT NULL DEFAULT TRUE
    )
  `);
  const toolColumns = await allAsync('PRAGMA table_info(tools)') as { name: string }[];
  if (!toolColumns.some((column) => column.name === 'listed')) {
    await runAsync('ALTER TABLE tools ADD COLUMN listed BOOLEAN NOT NULL DEFAULT TRUE');
  }

  await runAsync(`
    CREATE TABLE IF NOT EXISTS tool_borrows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      toolId INTEGER NOT NULL,
      userId INTEGER NOT NULL,
      borrowDate TEXT NOT NULL,
      returnDate TEXT,
      FOREIGN KEY (toolId) REFERENCES tools(id) ON DELETE CASCADE,
      FOREIGN KEY (userId) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  const { count } = await getAsync('SELECT COUNT(*) AS count FROM users');
  if (count === 0 && process.env.INITIAL_ACCOUNTS_JSON) {
    const accounts = parseInitialAccounts(process.env.INITIAL_ACCOUNTS_JSON);
    await withTransaction(async () => {
      for (const account of accounts) {
        await runAsync(
          `INSERT INTO users (name, firstName, lastName, email, passwordHash, role, color)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            `${account.firstName} ${account.lastName}`,
            account.firstName,
            account.lastName,
            account.email,
            await hashPassword(account.password),
            account.role,
            account.color ?? (account.role === 'admin' ? '#2563EB' : account.role === 'artisan' ? '#D97706' : '#0F766E'),
          ]
        );
      }
    });
  } else if (count === 0) {
    console.warn('No users are configured. Set INITIAL_ACCOUNTS_JSON to bootstrap an empty database.');
  }

  await runAsync(`
    UPDATE users SET role = 'artisan'
    WHERE role = 'admin'
      AND id <> (SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1)
  `);
  await runAsync("CREATE UNIQUE INDEX IF NOT EXISTS one_admin_account ON users(role) WHERE role = 'admin'");
  await runAsync('PRAGMA user_version = 1');
  if (resetRequested) {
    await runAsync(
      "INSERT INTO app_metadata (key, value) VALUES ('production_reset_v1', 'completed')"
    );
  }
}

async function dropApplicationTables() {
  for (const table of applicationTables) await runAsync(`DROP TABLE IF EXISTS ${table}`);
}

function parseInitialAccounts(value: string): InitialAccount[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error('INITIAL_ACCOUNTS_JSON must be a non-empty JSON array.');
  }

  const accounts = parsed.map((entry): InitialAccount => {
    if (!entry || typeof entry !== 'object') throw new Error('Each INITIAL_ACCOUNTS_JSON entry must be an object.');
    const account = entry as Record<string, unknown>;
    if (typeof account.firstName !== 'string' || !account.firstName.trim() ||
        typeof account.lastName !== 'string' || !account.lastName.trim() ||
        typeof account.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account.email) ||
        typeof account.password !== 'string' || !account.password ||
        !['admin', 'artisan', 'institut'].includes(String(account.role)) ||
        account.color !== undefined && (typeof account.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(account.color))) {
      throw new Error('INITIAL_ACCOUNTS_JSON contains an invalid account.');
    }
    return {
      firstName: account.firstName.trim(),
      lastName: account.lastName.trim(),
      email: account.email.trim().toLowerCase(),
      password: account.password,
      role: account.role as InitialAccount['role'],
      color: account.color as string | undefined,
    };
  });

  if (accounts.filter((account) => account.role === 'admin').length !== 1) {
    throw new Error('INITIAL_ACCOUNTS_JSON must contain exactly one admin account.');
  }
  return accounts;
}

export function runAsync(sql: string, params: any[] = []): Promise<any> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(error) {
      if (error) reject(error);
      else resolve(this);
    });
  });
}

export function getAsync(sql: string, params: any[] = []): Promise<any> {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
  });
}

export function allAsync(sql: string, params: any[] = []): Promise<any[]> {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || []));
  });
}

export async function withTransaction<T>(work: () => Promise<T>): Promise<T> {
  await runAsync('BEGIN IMMEDIATE');
  try {
    const result = await work();
    await runAsync('COMMIT');
    return result;
  } catch (error) {
    await runAsync('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

export function isUniqueConstraintError(error: unknown) {
  return (error as { message?: string })?.message?.includes('UNIQUE') === true;
}

export function closeDatabase() {
  return new Promise<void>((resolve, reject) => {
    db.close((error) => error ? reject(error) : resolve());
  });
}