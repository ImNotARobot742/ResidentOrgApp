import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const database = process.env.DATABASE_URL
  ? await import('./db.postgres.js')
  : await import('./db.sqlite.js');

export const isPostgres = Boolean(process.env.DATABASE_URL);
export const db = database.db;
export const databaseReady = database.databaseReady;
export const runAsync = database.runAsync;
export const getAsync = database.getAsync;
export const allAsync = database.allAsync;
export const withTransaction = database.withTransaction;
export const isUniqueConstraintError = database.isUniqueConstraintError;
export const closeDatabase = database.closeDatabase;