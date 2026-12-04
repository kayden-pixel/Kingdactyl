import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db.js';

/**
 * Database portability.
 *
 * The panel's records live in a SQLite file, and the files that matter for
 * the server itself — plugin jars, world folders, backups — stay in ordinary
 * file storage. This module moves the *records* between databases:
 *
 * - **export** writes every table into a portable JSON snapshot;
 * - **import** reads such a snapshot back into a database;
 * - **recover** restores the database file from the newest snapshot.
 *
 * A snapshot is plain JSON, so it can also be moved to another database
 * engine by hand: the table names and column names are the same everywhere.
 */
export interface DatabaseSnapshot {
  /** Snapshot format version, so a future format can be recognised. */
  format: 'kingdactyl-db';
  version: 1;
  exportedAt: string;
  engine: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** The tables that hold the panel's own records. */
export const PORTABLE_TABLES = [
  'users',
  'sessions',
  'audit_log',
  'players',
  'player_events',
  'plugin_installs',
  'backups',
  'scheduled_tasks',
  'task_runs',
  'settings',
  'config_backups',
  'resource_locks',
  'plugin_backups',
] as const;

/**
 * Reads every table into a portable snapshot.
 *
 * The rows are plain objects, so the snapshot can be serialised and moved
 * between engines without losing anything.
 */
export function exportDatabase(db: Db): DatabaseSnapshot {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const table of PORTABLE_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as unknown as Record<string, unknown>[];
    tables[table] = rows;
  }

  return {
    format: 'kingdactyl-db',
    version: 1,
    exportedAt: new Date().toISOString(),
    engine: 'sqlite',
    tables,
  };
}

/**
 * Checks that a value really is a snapshot this panel can read.
 *
 * The import refuses anything it does not understand rather than writing a
 * half-restored database.
 */
export function validateSnapshot(value: unknown): DatabaseSnapshot {
  if (!value || typeof value !== 'object') {
    throw new Error('The file is not a KingDactyl database snapshot.');
  }
  const candidate = value as Partial<DatabaseSnapshot>;
  if (candidate.format !== 'kingdactyl-db') {
    throw new Error('The file is not a KingDactyl database snapshot.');
  }
  if (typeof candidate.version !== 'number' || candidate.version < 1) {
    throw new Error('The snapshot has an unknown format version.');
  }
  if (!candidate.tables || typeof candidate.tables !== 'object') {
    throw new Error('The snapshot has no tables.');
  }
  for (const table of PORTABLE_TABLES) {
    const rows = candidate.tables[table];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) {
      throw new Error(`The snapshot's ${table} table is not a list of rows.`);
    }
  }
  return candidate as DatabaseSnapshot;
}

/**
 * Writes a snapshot into a database.
 *
 * The existing rows are cleared first, so the result is exactly the snapshot
 * and not a mixture of two databases. The write happens in one transaction, so
 * a failure leaves the database as it was.
 */
export function importDatabase(db: Db, snapshot: DatabaseSnapshot): { tables: number; rows: number } {
  const checked = validateSnapshot(snapshot);

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    let rows = 0;
    for (const table of PORTABLE_TABLES) {
      const data = checked.tables[table] ?? [];
      db.exec(`DELETE FROM ${table}`);
      for (const row of data) {
        const columns = Object.keys(row);
        if (columns.length === 0) continue;
        const placeholders = columns.map(() => '?').join(', ');
        db.prepare(
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`,
        ).run(...columns.map((column) => row[column] as never));
        rows += 1;
      }
    }
    db.exec('COMMIT');
    return { tables: PORTABLE_TABLES.length, rows };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * Writes a snapshot into the panel's snapshot folder.
 *
 * The snapshots are kept so a bad import can always be undone.
 */
export function writeSnapshotFile(dataDir: string, snapshot: DatabaseSnapshot): string {
  const folder = path.join(dataDir, 'db-snapshots');
  fs.mkdirSync(folder, { recursive: true });
  const stamp = snapshot.exportedAt.replace(/[:.]/g, '-');
  const file = path.join(folder, `kingdactyl-${stamp}.json`);
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2), 'utf8');
  return file;
}

/** The snapshot files on disk, newest first. */
export function listSnapshotFiles(dataDir: string): { file: string; createdAt: string; size: number }[] {
  const folder = path.join(dataDir, 'db-snapshots');
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(folder);
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.endsWith('.json'))
    .map((entry) => {
      const file = path.join(folder, entry);
      const stat = fs.statSync(file);
      return { file, createdAt: stat.mtime.toISOString(), size: stat.size };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Reads a snapshot file back and checks it. */
export function readSnapshotFile(file: string): DatabaseSnapshot {
  const raw = fs.readFileSync(file, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('The snapshot file is not valid JSON.');
  }
  return validateSnapshot(parsed);
}

/**
 * The health of the database file.
 *
 * The integrity check is SQLite's own, so the answer is a real measurement
 * rather than an assumption.
 */
export function inspectDatabase(db: Db, file: string): {
  engine: string;
  file: string;
  sizeBytes: number;
  integrity: string;
  tables: { name: string; rows: number }[];
} {
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(file).size;
  } catch {
    sizeBytes = 0;
  }

  let integrity = 'unknown';
  try {
    const rows = db.prepare('PRAGMA integrity_check').all() as unknown as { integrity_check: string }[];
    integrity = rows[0]?.integrity_check ?? 'unknown';
  } catch (error) {
    integrity = `unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }

  const tables = PORTABLE_TABLES.map((table) => {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as
      | { count: number }
      | undefined;
    return { name: table, rows: row?.count ?? 0 };
  });

  return { engine: 'sqlite', file, sizeBytes, integrity, tables };
}
