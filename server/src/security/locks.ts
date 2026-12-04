import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db.js';

/**
 * Owner-only resource locking.
 *
 * A locked resource cannot be edited, deleted, replaced or updated by
 * anybody except the owner. The lock applies to files in the server
 * directory and to plugin jars, so a staff member cannot quietly replace a
 * plugin or rewrite a configuration file the owner has locked.
 *
 * Every refused attempt is written to the audit log, because a refused
 * attempt is exactly the thing an owner wants to see.
 */
export type ResourceKind = 'file' | 'plugin' | 'config';

export interface ResourceLock {
  id: number;
  path: string;
  kind: ResourceKind;
  reason: string | null;
  lockedBy: string;
  createdAt: string;
}

export interface LockCheck {
  /** True when the caller may change the resource. */
  allowed: boolean;
  /** The lock that blocked the action, when there was one. */
  lock: ResourceLock | null;
}

export class ResourceLockError extends Error {
  constructor(
    message: string,
    readonly lock: ResourceLock,
  ) {
    super(message);
    this.name = 'ResourceLockError';
  }
}

export class ResourceLockService {
  constructor(private readonly db: Db) {}

  /** Every lock, newest first. */
  list(): ResourceLock[] {
    const rows = this.db
      .prepare(
        'SELECT id, path, kind, reason, locked_by, created_at FROM resource_locks ORDER BY created_at DESC',
      )
      .all() as unknown as {
      id: number;
      path: string;
      kind: string;
      reason: string | null;
      locked_by: string;
      created_at: string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      path: row.path,
      kind: row.kind as ResourceKind,
      reason: row.reason,
      lockedBy: row.locked_by,
      createdAt: row.created_at,
    }));
  }

  /** The lock on one path, or null when the path is not locked. */
  find(resourcePath: string): ResourceLock | null {
    const row = this.db
      .prepare(
        'SELECT id, path, kind, reason, locked_by, created_at FROM resource_locks WHERE path = ?',
      )
      .get(normalise(resourcePath)) as
      | {
          id: number;
          path: string;
          kind: string;
          reason: string | null;
          locked_by: string;
          created_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      path: row.path,
      kind: row.kind as ResourceKind,
      reason: row.reason,
      lockedBy: row.locked_by,
      createdAt: row.created_at,
    };
  }

  /**
   * Locks a resource.
   *
   * Locking something that is already locked updates its reason instead of
   * failing, so the owner can re-document a lock without unlocking first.
   */
  lock(options: {
    path: string;
    kind: ResourceKind;
    reason?: string | null;
    actor: string;
  }): ResourceLock {
    const target = normalise(options.path);
    const existing = this.find(target);
    if (existing) {
      this.db
        .prepare('UPDATE resource_locks SET reason = ?, locked_by = ? WHERE id = ?')
        .run(options.reason ?? null, options.actor, existing.id);
      return { ...existing, reason: options.reason ?? null, lockedBy: options.actor };
    }

    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO resource_locks (path, kind, reason, locked_by, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(target, options.kind, options.reason ?? null, options.actor, createdAt);

    const created = this.find(target);
    if (!created) throw new Error('The lock could not be created.');
    return created;
  }

  /** Removes a lock. Returns false when the path was not locked. */
  unlock(resourcePath: string): boolean {
    const result = this.db
      .prepare('DELETE FROM resource_locks WHERE path = ?')
      .run(normalise(resourcePath));
    return Number(result.changes) > 0;
  }

  /**
   * Checks whether a caller may change a resource.
   *
   * The owner is never blocked: the lock exists to stop other people, not
   * to lock the owner out of their own server.
   */
  check(options: {
    path: string;
    isOwner: boolean;
  }): LockCheck {
    if (options.isOwner) return { allowed: true, lock: null };
    const lock = this.find(options.path);
    if (!lock) return { allowed: true, lock: null };
    return { allowed: false, lock };
  }

  /**
   * Throws when a caller may not change a resource.
   *
   * The message names the lock and its reason so the refusal is clear in
   * the audit log and in the panel.
   */
  assertAllowed(options: { path: string; isOwner: boolean }): void {
    const result = this.check(options);
    if (result.allowed || !result.lock) return;
    throw new ResourceLockError(
      `${result.lock.path} is locked by ${result.lock.lockedBy}` +
        (result.lock.reason ? `: ${result.lock.reason}` : '.') +
        ' Only the owner can change it.',
      result.lock,
    );
  }

  /**
   * Checks a path and every path above it.
   *
   * Locking a directory protects everything inside it, so writing to
   * `plugins/SomePlugin/config.yml` is refused when `plugins` is locked.
   */
  assertAllowedDeep(options: {
    path: string;
    isOwner: boolean;
    serverDir: string;
  }): void {
    if (options.isOwner) return;
    const target = normalise(options.path);

    const lock = this.find(target);
    if (lock) {
      throw new ResourceLockError(
        `${lock.path} is locked by ${lock.lockedBy}` +
          (lock.reason ? `: ${lock.reason}` : '.') +
          ' Only the owner can change it.',
        lock,
      );
    }

    // Every parent directory of the target is checked as well.
    const relative = path.relative(options.serverDir, path.join(options.serverDir, target));
    const segments = relative.split(/[\\/]/).filter(Boolean);
    for (let index = 1; index < segments.length; index += 1) {
      const parent = segments.slice(0, index).join('/');
      const parentLock = this.find(parent);
      if (!parentLock) continue;
      throw new ResourceLockError(
        `${parentLock.path} is locked by ${parentLock.lockedBy}` +
          (parentLock.reason ? `: ${parentLock.reason}` : '.') +
          ' Only the owner can change anything inside it.',
        parentLock,
      );
    }
  }
}

/** Normalises a path so the same resource always has the same key. */
export function normalise(resourcePath: string): string {
  return resourcePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '')
    .trim();
}

/**
 * Lists the plugin jars that exist on disk.
 *
 * Used by the lock service to tell the owner what can be locked.
 */
export function pluginFilesOnDisk(pluginsDir: string): string[] {
  try {
    return fs
      .readdirSync(pluginsDir)
      .filter((entry) => entry.toLowerCase().endsWith('.jar'))
      .map((entry) => `plugins/${entry.replace(/^\./, '')}`);
  } catch {
    return [];
  }
}
