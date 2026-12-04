import type { Request, Response, NextFunction } from 'express';
import type { Db } from '../db.js';
import type { Permission, Role, Section, SessionUser } from '../contract.js';
import { generateSessionToken, hashSessionToken } from './password.js';
import {
  effectivePermissions,
  effectiveSections,
  roleHasPermission,
  roleHasPanelAccess,
} from './permissions.js';

export const SESSION_COOKIE = 'kingdactyl_session';

export interface SessionRecord {
  id: string;
  user_id: number;
  created_at: string;
  expires_at: string;
  last_seen: string;
  ip: string | null;
  user_agent: string | null;
  revoked_at: string | null;
}

export interface AuthUser {
  id: number;
  accountId: string;
  username: string;
  role: Role;
  /** The sections this account may reach. */
  sections: Section[];
  /** True when the account holds the panel ownership binding. */
  isOwner: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authUser?: AuthUser;
      sessionId?: string;
    }
  }
}

export class SessionManager {
  constructor(
    private readonly db: Db,
    private readonly secret: string,
    private readonly sessionHours: number,
  ) {}

  create(userId: number, ip: string | null, userAgent: string | null): string {
    const token = generateSessionToken();
    const now = new Date();
    const expires = new Date(now.getTime() + this.sessionHours * 3600_000);
    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        hashSessionToken(token),
        userId,
        hashSessionToken(token),
        now.toISOString(),
        expires.toISOString(),
        now.toISOString(),
        ip,
        userAgent,
      );
    return token;
  }

  /**
   * Resolves a cookie token to its session and user.
   *
   * Returns null when the token is unknown, revoked, expired, or belongs to
   * a user that no longer exists.
   */
  resolve(token: string | undefined): { user: AuthUser; sessionId: string } | null {
    if (!token) return null;
    const row = this.db
      .prepare(
        `SELECT s.id, s.expires_at, s.revoked_at, u.id AS user_id, u.username, u.role,
                u.account_id, u.disabled, u.sections,
                (SELECT value FROM settings WHERE key = 'owner_account_id') AS owner_account_id
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ?`,
      )
      .get(hashSessionToken(token)) as
      | {
          id: string;
          expires_at: string;
          revoked_at: string | null;
          user_id: number;
          username: string;
          role: Role;
          account_id: string | null;
          disabled: number;
          sections: string | null;
          owner_account_id: string | null;
        }
      | undefined;

    if (!row) return null;
    if (row.revoked_at) return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) return null;
    // A disabled account cannot keep using a session it already holds.
    if (row.disabled === 1) return null;

    const accountId = row.account_id ?? '';
    const isOwner = accountId !== '' && accountId === (row.owner_account_id ?? '');
    const sections = effectiveSections(row.role, parseSections(row.sections));

    return {
      user: {
        id: row.user_id,
        accountId,
        username: row.username,
        role: row.role,
        sections,
        isOwner,
      },
      sessionId: row.id,
    };
  }

  touch(sessionId: string): void {
    this.db
      .prepare('UPDATE sessions SET last_seen = ? WHERE id = ?')
      .run(new Date().toISOString(), sessionId);
  }

  revoke(sessionId: string): void {
    this.db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), sessionId);
  }

  revokeAllForUser(userId: number): void {
    this.db
      .prepare(
        'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
      )
      .run(new Date().toISOString(), userId);
  }

  /** Removes sessions that expired more than a day ago. */
  prune(): void {
    const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(cutoff);
  }

  listForUser(userId: number): (SessionRecord & { current: boolean })[] {
    const rows = this.db
      .prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC')
      .all(userId) as unknown as SessionRecord[];
    return rows.map((row) => ({ ...row, current: false }));
  }
}

export function setSessionCookie(res: Response, token: string, secure: boolean, maxAgeMs: number): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure,
    maxAge: maxAgeMs,
    path: '/',
  });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

export interface AuthMiddlewareOptions {
  sessions: SessionManager;
}

/**
 * Attaches `req.authUser` when a valid session cookie is present.
 * It never rejects the request: route-level `requirePermission` does that.
 */
export function attachUser(options: AuthMiddlewareOptions) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    const resolved = options.sessions.resolve(token);
    if (resolved) {
      req.authUser = resolved.user;
      req.sessionId = resolved.sessionId;
      options.sessions.touch(resolved.sessionId);
    }
    next();
  };
}

/** Rejects the request when the caller is not signed in. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'unauthorized', message: 'Sign in to continue.' });
    return;
  }
  next();
}

/** Rejects the request when the caller lacks the required permission. */
export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'unauthorized', message: 'Sign in to continue.' });
      return;
    }
    const user = req.authUser;
    // The owner holds every permission, including ones added later.
    const allowed =
      user.isOwner ||
      (effectivePermissions(user.role, user.sections).includes(permission) &&
        roleHasPermission(user.role, permission));

    if (!allowed) {
      res.status(403).json({
        error: 'forbidden',
        message: `Your role (${user.role}) does not allow ${permission}.`,
      });
      return;
    }
    next();
  };
}

/**
 * Rejects the request when the caller has no panel access at all.
 *
 * The lower ranks are staff records without panel sections, so they are
 * refused rather than shown an empty panel.
 */
export function requirePanelAccess() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'unauthorized', message: 'Sign in to continue.' });
      return;
    }
    if (!req.authUser.isOwner && !roleHasPanelAccess(req.authUser.role)) {
      res.status(403).json({
        error: 'no_panel_access',
        message: 'Your role does not have access to the panel.',
      });
      return;
    }
    next();
  };
}

/** Reads a stored section list, ignoring anything that is not a section. */
export function parseSections(raw: string | null | undefined): Section[] | null {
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

/** Maps a database row to the shape the frontend expects. */
export function toSessionUser(row: {
  id: number;
  account_id?: string | null;
  username: string;
  role: Role;
  created_at: string;
  last_login_at: string | null;
  disabled?: number;
  minecraft_uuid?: string | null;
  auto_op?: number;
  sections?: string | null;
  is_owner?: boolean;
}): SessionUser {
  const sections = effectiveSections(row.role, parseSections(row.sections));
  return {
    id: row.id,
    accountId: row.account_id ?? '',
    username: row.username,
    role: row.role,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    disabled: row.disabled === 1,
    minecraftUuid: row.minecraft_uuid ?? null,
    autoOp: row.auto_op === 1,
    sections,
    permissions: effectivePermissions(row.role, sections),
    isOwner: row.is_owner === true,
  };
}
