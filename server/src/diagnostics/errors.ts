import { createHash } from 'node:crypto';
import type { Db } from '../db.js';
import type { ConsoleLine } from '../contract.js';

export function redact(text: string): string {
  return text
    .replace(/(bearer\s+)[\w.\-]+/gi, '$1[REDACTED]')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, 'https://[REDACTED]@')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP]')
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{15,}\b/g, '[REDACTED]');
}
export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (value) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!,
  );
}
export interface Diagnostic {
  id: string;
  title: string;
  severity: string;
  plugin: string | null;
  firstAt: number;
  lastAt: number;
  count: number;
  resolved: boolean;
  trace: string;
  context: string;
  environment?: string;
}
export class ErrorStore {
  private context: string[] = [];
  private active: { id: string; at: number } | null = null;
  private environment: Record<string, string> = {};
  private pluginVersions = new Map<string, string>();
  readonly limit: number;
  readonly days: number;
  constructor(private db: Db) {
    this.limit = Math.min(5000, Math.max(10, Number(process.env.KINGDACTYL_ERROR_LIMIT) || 500));
    this.days = Math.min(
      365,
      Math.max(1, Number(process.env.KINGDACTYL_ERROR_RETENTION_DAYS) || 30),
    );
    db.exec(`CREATE TABLE IF NOT EXISTS diagnostic_errors (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, severity TEXT NOT NULL, plugin TEXT,
      firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL, count INTEGER NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0, trace TEXT NOT NULL, context TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS diagnostic_reads (user_id INTEGER PRIMARY KEY, read_at INTEGER NOT NULL);`);
    const columns = db.prepare('PRAGMA table_info(diagnostic_errors)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'environment'))
      db.exec("ALTER TABLE diagnostic_errors ADD COLUMN environment TEXT NOT NULL DEFAULT '{}'");
    this.prune();
  }
  ingest(line: ConsoleLine): void {
    if (line.internal) return;
    const raw = line.text.slice(0, 4096);
    const java = /Running Java\s+([\d.+_-]+)/i.exec(raw);
    const minecraft =
      /(?:Starting minecraft server version|Minecraft version:)\s+([\d.A-Za-z+_-]+)/i.exec(raw);
    const pluginInfo = /(?:Enabling|Loading) ([\w.-]{1,80}) v([\w.+-]{1,80})/i.exec(raw);
    if (java) this.environment.java = java[1]!;
    if (minecraft) this.environment.minecraft = minecraft[1]!;
    if (pluginInfo && this.pluginVersions.size < 256)
      this.pluginVersions.set(pluginInfo[1]!, pluginInfo[2]!);
    const text = redact(line.text).slice(0, 4096);
    const continuation = /^\s*(at |Caused by:|Suppressed:|\.\.\. \d+ more)/.test(text);
    if (continuation && this.active && line.at - this.active.at < 10_000) {
      this.db
        .prepare('UPDATE diagnostic_errors SET trace=substr(trace || ?,1,16384) WHERE id=?')
        .run('\n' + text, this.active.id);
      return;
    }
    if (
      /\b(ERROR|SEVERE|FATAL|WARN|WARNING)\b|Exception|OutOfMemoryError|Could not (load|enable)|Failed to start|exited unexpectedly/i.test(
        text,
      )
    ) {
      const normalized = text
        .replace(/\d+/g, '#')
        .replace(/\[[\d: .-]+\]/g, '')
        .slice(0, 512);
      const id = createHash('sha256').update(normalized).digest('hex');
      const plugin = /(?:enabling|loading|disabling) ([\w.-]{1,80})|(?:ERROR|WARN|INFO)\]:?\s*\[([\w.-]{1,80})\]/i.exec(text);
      const pluginName = plugin?.[1] ?? plugin?.[2] ?? null;
      const environment = {
        ...this.environment,
        pluginVersion: pluginName
          ? (this.pluginVersions.get(pluginName) ?? 'not recorded')
          : 'not recorded',
      };
      this.db
        .prepare(
          `INSERT INTO diagnostic_errors (id,title,severity,plugin,firstAt,lastAt,count,trace,context)
        VALUES(?,?,?,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET count=count+1,lastAt=excluded.lastAt,resolved=0,trace=excluded.trace,context=excluded.context`,
        )
        .run(
          id,
          text.slice(0, 250),
          /WARN/i.test(text) ? 'warning' : 'error',
          pluginName,
          line.at,
          line.at,
          text,
          this.context.join('\n'),
        );
      this.db
        .prepare('UPDATE diagnostic_errors SET environment=? WHERE id=?')
        .run(JSON.stringify(environment), id);
      this.active = { id, at: line.at };
      this.prune();
    } else this.active = null;
    this.context.push(text);
    this.context = this.context.slice(-8);
  }
  prune(): void {
    this.db
      .prepare('DELETE FROM diagnostic_errors WHERE lastAt < ?')
      .run(Date.now() - this.days * 86400000);
    this.db
      .prepare(
        'DELETE FROM diagnostic_errors WHERE id NOT IN (SELECT id FROM diagnostic_errors ORDER BY lastAt DESC LIMIT ?)',
      )
      .run(this.limit);
  }
  list(): Diagnostic[] {
    this.prune();
    return this.db
      .prepare('SELECT * FROM diagnostic_errors ORDER BY lastAt DESC')
      .all() as unknown as Diagnostic[];
  }
  get(id: string): Diagnostic | undefined {
    return this.db.prepare('SELECT * FROM diagnostic_errors WHERE id=?').get(id) as unknown as
      Diagnostic | undefined;
  }
  unread(user: number): number {
    return (
      this.db
        .prepare(
          'SELECT COUNT(*) AS count FROM diagnostic_errors WHERE lastAt > COALESCE((SELECT read_at FROM diagnostic_reads WHERE user_id=?),0)',
        )
        .get(user) as { count: number }
    ).count;
  }
  read(user: number): void {
    this.db
      .prepare(
        'INSERT INTO diagnostic_reads VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET read_at=excluded.read_at',
      )
      .run(user, Date.now());
  }
  resolve(id: string): void {
    this.db.prepare('UPDATE diagnostic_errors SET resolved=1 WHERE id=?').run(id);
  }
}
export function report(error: Diagnostic, environment: Record<string, string>): string {
  const safe = (value: unknown) => escapeHtml(redact(String(value)));
  let recorded: Record<string, string> = {};
  try {
    recorded = JSON.parse(error.environment ?? '{}');
  } catch {
    /* Legacy diagnostics have no version snapshot. */
  }
  const versions = { ...environment, ...recorded };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kingdactyl diagnostic</title>
  <style>body{font:16px/1.6 system-ui,sans-serif;background:#10151e;color:#e6edf5;margin:0}main{max-width:960px;margin:auto;padding:32px 20px}header{border-bottom:1px solid #344155;margin-bottom:24px}h1{font-size:1.6rem;overflow-wrap:anywhere}h2{font-size:1.1rem;color:#b3d5ff}small,dt{color:#a6b6cb}section{margin:20px 0;padding:20px;border:1px solid #344155;border-radius:10px}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;background:#080d14;padding:16px;border-radius:6px}dl{display:grid;grid-template-columns:140px 1fr;gap:8px}dd{margin:0;overflow-wrap:anywhere}a{color:#8dc0ff}@media print{body{background:white;color:black}section{break-inside:avoid}pre{background:#eee}}</style></head>
  <body><main><header><small>KINGDACTYL · PRIVATE DIAGNOSTIC</small><h1>${safe(error.title)}</h1><p>${safe(error.severity)} · ${safe(error.count)} occurrences · ${error.resolved ? 'Marked resolved' : 'Needs review'}</p></header>
  <section><h2>Summary and environment</h2><dl><dt>First recorded</dt><dd>${safe(new Date(error.firstAt).toISOString())}</dd><dt>Last recorded</dt><dd>${safe(new Date(error.lastAt).toISOString())}</dd><dt>Affected plugin</dt><dd>${safe(error.plugin ?? 'Not identified')}</dd>${Object.entries(
    versions,
  )
    .map(([key, value]) => `<dt>${safe(key)}</dt><dd>${safe(value)}</dd>`)
    .join('')}</dl></section>
  <section><h2>Stack trace</h2><pre>${safe(error.trace)}</pre><details><summary>Recent log context</summary><pre>${safe(error.context)}</pre></details></section>
  <section><h2>Possible cause</h2><p>Not verified. Inspect the first exception and the affected plugin's documented requirements. This report does not claim that a plugin was repaired.</p><h2>Troubleshooting</h2><ol><li>Preserve a restorable backup.</li><li>Check Java, Minecraft and plugin version compatibility.</li><li>Review the complete original log privately before changing configuration.</li></ol><p><a href="https://docs.papermc.io/paper/troubleshooting/" rel="noreferrer">Paper troubleshooting documentation</a></p></section>
  <footer><p>AI analysis is not included unless requested separately in the panel. Nothing was uploaded automatically. Redaction is best effort; review this report before sharing.</p></footer></main></body></html>`;
}
