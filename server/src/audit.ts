import type { Db } from './db.js';
import type { AuditEntry } from './contract.js';

/**
 * Append-only audit log.
 *
 * Every privileged action writes one row here. Rows are never updated or
 * deleted, so the log is a trustworthy record of who did what.
 */
export class AuditLog {
  constructor(private readonly db: Db) {}

  record(params: {
    actor: string;
    action: string;
    target?: string | null;
    metadata?: Record<string, unknown> | null;
    ip?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (at, actor, action, target, metadata, ip)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        new Date().toISOString(),
        params.actor,
        params.action,
        params.target ?? null,
        params.metadata ? JSON.stringify(params.metadata) : null,
        params.ip ?? null,
      );
  }

  list(options: { limit: number; offset: number; actor?: string; action?: string }): {
    items: AuditEntry[];
    total: number;
  } {
    const where: string[] = [];
    const params: (string | number)[] = [];

    if (options.actor) {
      where.push('actor = ?');
      params.push(options.actor);
    }
    if (options.action) {
      where.push('action LIKE ?');
      params.push(`%${options.action}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS count FROM audit_log ${clause}`).get(...params) as {
        count: number;
      }
    ).count;

    const rows = this.db
      .prepare(
        `SELECT id, at, actor, action, target, metadata, ip
           FROM audit_log ${clause}
          ORDER BY id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, options.limit, options.offset) as unknown as {
      id: number;
      at: string;
      actor: string;
      action: string;
      target: string | null;
      metadata: string | null;
      ip: string | null;
    }[];

    return {
      total,
      items: rows.map((row) => ({
        id: row.id,
        at: row.at,
        actor: row.actor,
        action: row.action,
        target: row.target,
        metadata: row.metadata ? (JSON.parse(row.metadata) as Record<string, unknown>) : null,
        ip: row.ip,
      })),
    };
  }
}
