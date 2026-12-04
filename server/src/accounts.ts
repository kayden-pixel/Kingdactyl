import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import type { Role, Section } from './contract.js';
import { effectiveSections } from './auth/permissions.js';

/**
 * Panel accounts.
 *
 * Every account has an immutable identifier (`account_id`). Ownership is
 * bound to that identifier and not to the username, so the owner can change
 * their username without handing ownership to somebody else, and no other
 * account can claim it.
 */
export interface Account {
  id: number;
  accountId: string;
  username: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string | null;
  disabled: boolean;
  minecraftName: string | null;
  minecraftUuid: string | null;
  autoOp: boolean;
  /** The management sections this account may reach. */
  sections: Section[];
  /** True when the account holds the panel ownership binding. */
  isOwner: boolean;
}

interface AccountRow {
  id: number;
  account_id: string | null;
  username: string;
  role: Role;
  created_at: string;
  last_login_at: string | null;
  disabled: number;
  minecraft_uuid: string | null;
  auto_op: number;
  sections: string | null;
}

const OWNER_SETTING = 'owner_account_id';

export class AccountService {
  constructor(private readonly db: Db) {}

  /**
   * The immutable identifier of the owner account.
   *
   * The first owner account created becomes the owner and is recorded in
   * the settings table. Later accounts may hold the owner role, but they do
   * not hold the owner binding.
   */
  ownerAccountId(): string | null {
    const row = this.db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(OWNER_SETTING) as { value: string } | undefined;
    if (row?.value) return row.value;

    const owner = this.db
      .prepare("SELECT account_id FROM users WHERE role = 'owner' AND account_id IS NOT NULL ORDER BY id ASC LIMIT 1")
      .get() as { account_id: string } | undefined;
    if (!owner?.account_id) return null;

    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(OWNER_SETTING, owner.account_id);
    return owner.account_id;
  }

  /** True when the account identifier holds the ownership binding. */
  isOwner(accountId: string | null | undefined): boolean {
    if (!accountId) return false;
    const owner = this.ownerAccountId();
    return owner !== null && owner === accountId;
  }

  /** Every account, oldest first. */
  list(): Account[] {
    const rows = this.db
      .prepare(
        'SELECT id, account_id, username, role, created_at, last_login_at, disabled, minecraft_uuid, auto_op, sections FROM users ORDER BY id ASC',
      )
      .all() as unknown as AccountRow[];
    return rows.map((row) => toAccount(row, this.isOwner(row.account_id)));
  }

  /** One account by its numeric row id. */
  get(id: number): Account | null {
    const row = this.db
      .prepare(
        'SELECT id, account_id, username, role, created_at, last_login_at, disabled, minecraft_uuid, auto_op, sections FROM users WHERE id = ?',
      )
      .get(id) as unknown as AccountRow | undefined;
    return row ? toAccount(row, this.isOwner(row.account_id)) : null;
  }

  /** One account by its immutable identifier. */
  getByAccountId(accountId: string): Account | null {
    const row = this.db
      .prepare(
        'SELECT id, account_id, username, role, created_at, last_login_at, disabled, minecraft_uuid, auto_op, sections FROM users WHERE account_id = ?',
      )
      .get(accountId) as unknown as AccountRow | undefined;
    return row ? toAccount(row, this.isOwner(row.account_id)) : null;
  }

  /** One account by its username. */
  getByUsername(username: string): Account | null {
    const row = this.db
      .prepare(
        'SELECT id, account_id, username, role, created_at, last_login_at, disabled, minecraft_uuid, auto_op, sections FROM users WHERE username = ?',
      )
      .get(username) as unknown as AccountRow | undefined;
    return row ? toAccount(row, this.isOwner(row.account_id)) : null;
  }

  /** Creates an account with a fresh immutable identifier. */
  create(input: { username: string; passwordHash: string; role: Role }): Account {
    const accountId = randomUUID();
    this.db
      .prepare(
        'INSERT INTO users (username, password_hash, role, created_at, account_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(input.username, input.passwordHash, input.role, new Date().toISOString(), accountId);

    // The very first account owns the panel.
    if (!this.ownerAccountId()) {
      this.db
        .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(OWNER_SETTING, accountId);
    }

    const created = this.getByAccountId(accountId);
    if (!created) throw new Error('The account was created but could not be read back.');
    return created;
  }

  /** Changes the username. The immutable identifier is never touched. */
  rename(id: number, username: string): void {
    this.db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, id);
  }

  /** Changes the role. */
  setRole(id: number, role: Role): void {
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  }

  /** Replaces the password hash. */
  setPasswordHash(id: number, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, id);
  }

  /**
   * Enables or disables an account.
   *
   * A disabled account cannot sign in and every session it holds is
   * revoked, so disabling takes effect immediately.
   */
  setDisabled(id: number, disabled: boolean): void {
    this.db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
  }

  /** Links a Minecraft account and the automatic operator setting. */
  setMinecraftIdentity(
    id: number,
    identity: { name: string | null; uuid: string | null; autoOp: boolean },
  ): void {
    this.db
      .prepare('UPDATE users SET minecraft_uuid = ?, auto_op = ? WHERE id = ?')
      .run(identity.uuid, identity.autoOp ? 1 : 0, id);
    if (identity.name) {
      const existing = this.db
        .prepare('SELECT name FROM players WHERE name = ?')
        .get(identity.name) as { name: string } | undefined;
      if (existing) {
        this.db
          .prepare('UPDATE players SET uuid = ? WHERE name = ?')
          .run(identity.uuid, identity.name);
      } else {
        const now = new Date().toISOString();
        this.db
          .prepare('INSERT INTO players (name, uuid, first_seen, last_seen) VALUES (?, ?, ?, ?)')
          .run(identity.name, identity.uuid, now, now);
      }
    }
  }

  /**
   * Replaces the sections an account may reach.
   *
   * An empty list clears the override, so the role's own sections apply
   * again. The owner always reaches every section.
   */
  setSections(id: number, sections: readonly Section[]): void {
    this.db
      .prepare('UPDATE users SET sections = ? WHERE id = ?')
      .run(sections.length > 0 ? JSON.stringify([...sections]) : null, id);
  }

  /** The sections an account holds, with the role's defaults applied. */
  sectionsFor(id: number): Section[] {
    const row = this.db
      .prepare('SELECT role, sections FROM users WHERE id = ?')
      .get(id) as { role: Role; sections: string | null } | undefined;
    if (!row) return [];
    return effectiveSections(row.role, parseSectionList(row.sections));
  }

  /** The account that owns the panel. */
  owner(): Account | null {
    const ownerId = this.ownerAccountId();
    if (!ownerId) return null;
    const account = this.getByAccountId(ownerId);
    return account ?? null;
  }
}

/** Reads a stored section list, ignoring anything that is not a section. */
function parseSectionList(raw: string | null): Section[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const sections = parsed.filter((entry): entry is Section => typeof entry === 'string');
    return sections.length > 0 ? sections : null;
  } catch {
    return null;
  }
}

function toAccount(row: AccountRow, isOwner: boolean): Account {
  return {
    id: row.id,
    accountId: row.account_id ?? '',
    username: row.username,
    role: row.role,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    disabled: row.disabled === 1,
    minecraftUuid: row.minecraft_uuid,
    autoOp: row.auto_op === 1,
    minecraftName: null,
    sections: effectiveSections(row.role, parseSectionList(row.sections)),
    isOwner,
  };
}
