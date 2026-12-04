import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/**
 * Panel database.
 *
 * Uses the SQLite build bundled with Node itself (`node:sqlite`), so the
 * panel has no native compilation step and installs cleanly on a
 * non-root VPS without build tooling.
 */
export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('owner','admin','moderator')),
  created_at    TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen  TEXT NOT NULL,
  ip         TEXT,
  user_agent TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);

CREATE TABLE IF NOT EXISTS audit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  actor    TEXT NOT NULL,
  action   TEXT NOT NULL,
  target   TEXT,
  metadata TEXT,
  ip       TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor);

CREATE TABLE IF NOT EXISTS players (
  name       TEXT PRIMARY KEY COLLATE NOCASE,
  uuid       TEXT,
  first_seen TEXT,
  last_seen  TEXT
);

CREATE TABLE IF NOT EXISTS player_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  player_name TEXT NOT NULL,
  action     TEXT NOT NULL,
  detail     TEXT,
  actor      TEXT NOT NULL,
  at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_events_at ON player_events(at DESC);
CREATE INDEX IF NOT EXISTS idx_player_events_player ON player_events(player_name);

CREATE TABLE IF NOT EXISTS plugin_installs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name   TEXT NOT NULL,
  project_slug TEXT,
  source      TEXT NOT NULL,
  version     TEXT,
  action      TEXT NOT NULL,
  actor       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  success     INTEGER NOT NULL,
  message     TEXT
);

CREATE TABLE IF NOT EXISTS backups (
  id               TEXT PRIMARY KEY,
  file_name        TEXT NOT NULL,
  size             INTEGER NOT NULL,
  created_at       TEXT NOT NULL,
  origin           TEXT NOT NULL,
  includes_worlds  INTEGER NOT NULL,
  checksum         TEXT,
  duration_seconds REAL
);

CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  type            TEXT NOT NULL,
  schedule        TEXT NOT NULL,
  timezone        TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  command         TEXT,
  warning_minutes TEXT NOT NULL DEFAULT '[]',
  last_run_at     TEXT,
  last_status     TEXT,
  last_message    TEXT,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
  task_name   TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL,
  output      TEXT
);
CREATE INDEX IF NOT EXISTS idx_task_runs_started ON task_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS config_backups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  path       TEXT NOT NULL,
  backup_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  actor      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_config_backups_path ON config_backups(path);

CREATE TABLE IF NOT EXISTS resource_locks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  path       TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL,
  reason     TEXT,
  locked_by  TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resource_locks_path ON resource_locks(path);

CREATE TABLE IF NOT EXISTS plugin_backups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name   TEXT NOT NULL,
  backup_path TEXT NOT NULL,
  version     TEXT,
  source      TEXT,
  reason      TEXT,
  created_at  TEXT NOT NULL,
  actor       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plugin_backups_file ON plugin_backups(file_name);
`;

export function openDatabase(file: string): Db {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(SCHEMA);
  migrate(db, file);
  return db;
}

/**
 * Columns added after the first release.
 *
 * SQLite cannot add a column conditionally, so every column is checked
 * against the table definition first. The migration is idempotent and runs
 * on every boot.
 */
const USER_COLUMNS: ReadonlyArray<{ name: string; definition: string }> = [
  { name: 'account_id', definition: 'account_id TEXT' },
  { name: 'disabled', definition: 'disabled INTEGER NOT NULL DEFAULT 0' },
  { name: 'minecraft_uuid', definition: 'minecraft_uuid TEXT' },
  { name: 'auto_op', definition: 'auto_op INTEGER NOT NULL DEFAULT 0' },
  { name: 'sections', definition: 'sections TEXT' },
];

/**
 * The roles the users table accepts.
 *
 * The original table carried a CHECK constraint that only allowed three
 * roles. SQLite cannot change a constraint in place, so the table is
 * rebuilt when the stored roles no longer fit.
 */
const ALLOWED_ROLES = [
  'owner',
  'co-owner',
  'ceo',
  'manager',
  'administrator',
  'admin',
  'moderator',
  'member',
] as const;

function migrate(db: Db, file: string): void {
  const columns = new Set(
    (db.prepare('PRAGMA table_info(users)').all() as unknown as { name: string }[]).map(
      (row) => row.name,
    ),
  );

  for (const column of USER_COLUMNS) {
    if (!columns.has(column.name)) {
      db.exec(`ALTER TABLE users ADD COLUMN ${column.definition}`);
    }
  }

  // Every account carries an immutable identifier. Ownership is bound to
  // that identifier rather than to the username, so an owner can rename
  // their account without moving ownership to somebody else.
  const withoutId = db
    .prepare('SELECT id FROM users WHERE account_id IS NULL OR account_id = ?')
    .all('') as unknown as { id: number }[];
  for (const row of withoutId) {
    db.prepare('UPDATE users SET account_id = ? WHERE id = ?').run(randomUUID(), row.id);
  }

  migrateUserRoles(db, file);
}

/**
 * Rebuilds the users table when its role constraint is too narrow.
 *
 * The rows are copied into a new table that accepts every role, so an
 * account keeps its identifier, password and ownership binding. The rebuild
 * only happens once, when the constraint no longer fits.
 */
function migrateUserRoles(db: Db, file: string): void {
  const definition = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get() as { sql: string | null } | undefined;

  const allowed = allowedRolesIn(definition?.sql ?? '');
  const needsRebuild =
    allowed !== null && ALLOWED_ROLES.some((role) => !allowed.includes(role));

  if (!needsRebuild) {
    // The constraint is wide enough. A stored role the table does not know
    // about would still be refused, so those rows are moved to the lowest
    // rank instead.
    const roles = (
      db.prepare('SELECT DISTINCT role FROM users').all() as unknown as { role: string }[]
    ).map((row) => row.role);
    const unknown = roles.filter((role) => !(ALLOWED_ROLES as readonly string[]).includes(role));
    if (unknown.length > 0) {
      db.prepare("UPDATE users SET role = 'member' WHERE role = ?").run(unknown[0]!);
    }
    return;
  }

  // The table is rebuilt, so the current file is copied first. The copy is
  // taken with the write-ahead log, so it holds every record.
  backupDatabaseFile(file);

  const quoted = ALLOWED_ROLES.map((role) => `'${role}'`).join(',');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE users_migrated (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        username        TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash   TEXT NOT NULL,
        role            TEXT NOT NULL CHECK (role IN (${quoted})),
        created_at      TEXT NOT NULL,
        last_login_at   TEXT,
        account_id      TEXT,
        disabled        INTEGER NOT NULL DEFAULT 0,
        minecraft_uuid  TEXT,
        auto_op         INTEGER NOT NULL DEFAULT 0,
        sections        TEXT
      )
    `);
    db.exec(`
      INSERT INTO users_migrated
        (id, username, password_hash, role, created_at, last_login_at,
         account_id, disabled, minecraft_uuid, auto_op, sections)
      SELECT
        id, username, password_hash,
        CASE WHEN role IN (${quoted}) THEN role ELSE 'member' END,
        created_at, last_login_at,
        account_id, disabled, minecraft_uuid, auto_op, sections
      FROM users
    `);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_migrated RENAME TO users');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * The roles the users table accepts, read from its own definition.
 *
 * The constraint is written into the table SQL, so it is the only place the
 * real list can be found. An empty result means the table has no role
 * constraint at all.
 */
function allowedRolesIn(sql: string): string[] | null {
  const match = sql.match(/role\s+IN\s*\(([^)]*)\)/i);
  if (!match) return null;
  return match[1]!
    .split(',')
    .map((entry) => entry.trim().replace(/^'|'$/g, ''))
    .filter((entry) => entry.length > 0);
}

/**
 * Copies the database file, with its write-ahead log, next to itself.
 *
 * The copy is a plain file copy of both the database and the log, so it can
 * be restored exactly as it was.
 */
function backupDatabaseFile(file: string): void {
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = `${file}.${stamp}.bak`;
    fs.copyFileSync(file, target);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(`${file}${suffix}`)) fs.copyFileSync(`${file}${suffix}`, `${target}${suffix}`);
    }
  } catch {
    // A backup that cannot be taken must not stop the panel from starting.
  }
}

/** Runs a function inside a transaction, rolling back on failure. */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
