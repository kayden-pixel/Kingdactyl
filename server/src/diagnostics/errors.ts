import { createHash } from 'node:crypto';
import type { Db } from '../db.js';
import type { ConsoleLine } from '../contract.js';

export function redact(text: string): string {
  return text.replace(/(bearer\s+)[\w.\-]+/gi, '$1[REDACTED]')
    .replace(/((?:password|passwd|token|secret|api[_-]?key)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/https?:\/\/[^\s/@]+:[^\s/@]+@/gi, 'https://[REDACTED]@')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '[IP]')
    .replace(/\b(?:sk-|AIza)[A-Za-z0-9_-]{15,}\b/g, '[REDACTED]');
}
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, value => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[value]!));
}
export interface Diagnostic {
  id: string; title: string; severity: string; plugin: string | null;
  firstAt: number; lastAt: number; count: number; resolved: boolean; trace: string; context: string;
}
export class ErrorStore {
  private context: string[] = [];
  private active: {id: string; at: number} | null = null;
  readonly limit: number;
  readonly days: number;
  constructor(private db: Db) {
    this.limit = Math.min(5000, Math.max(10, Number(process.env.KINGDACTYL_ERROR_LIMIT) || 500));
    this.days = Math.min(365, Math.max(1, Number(process.env.KINGDACTYL_ERROR_RETENTION_DAYS) || 30));
    db.exec(`CREATE TABLE IF NOT EXISTS diagnostic_errors (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, severity TEXT NOT NULL, plugin TEXT,
      firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL, count INTEGER NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0, trace TEXT NOT NULL, context TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS diagnostic_reads (user_id INTEGER PRIMARY KEY, read_at INTEGER NOT NULL);`);
    this.prune();
  }
  ingest(line: ConsoleLine): void {
    if (line.internal) return;
    const text=redact(line.text).slice(0,4096);
    const continuation=/^\s*(at |Caused by:|Suppressed:|\.\.\. \d+ more)/.test(text);
    if (continuation && this.active && line.at-this.active.at<10_000) {
      this.db.prepare('UPDATE diagnostic_errors SET trace=substr(trace || ?,1,16384) WHERE id=?').run('\n'+text,this.active.id);
      return;
    }
    if (/\b(ERROR|SEVERE|FATAL|WARN|WARNING)\b|Exception|OutOfMemoryError|Could not (load|enable)|Failed to start|exited unexpectedly/i.test(text)) {
      const normalized=text.replace(/\d+/g,'#').replace(/\[[\d: .-]+\]/g,'').slice(0,512);
      const id=createHash('sha256').update(normalized).digest('hex');
      const plugin=/\[([^\]]+)\].*(?:Enabling|Disabling)|(?:enabling|loading) (\S+)/i.exec(text);
      this.db.prepare(`INSERT INTO diagnostic_errors (id,title,severity,plugin,firstAt,lastAt,count,trace,context)
        VALUES(?,?,?,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET count=count+1,lastAt=excluded.lastAt,resolved=0,trace=excluded.trace,context=excluded.context`)
        .run(id,text.slice(0,250),/WARN/i.test(text)?'warning':'error',plugin?.[2]??plugin?.[1]??null,line.at,line.at,text,this.context.join('\n'));
      this.active={id,at:line.at}; this.prune();
    } else this.active=null;
    this.context.push(text); this.context=this.context.slice(-8);
  }
  prune(): void {
    this.db.prepare('DELETE FROM diagnostic_errors WHERE lastAt < ?').run(Date.now()-this.days*86400000);
    this.db.prepare('DELETE FROM diagnostic_errors WHERE id NOT IN (SELECT id FROM diagnostic_errors ORDER BY lastAt DESC LIMIT ?)').run(this.limit);
  }
  list(): Diagnostic[] {this.prune();return this.db.prepare('SELECT * FROM diagnostic_errors ORDER BY lastAt DESC').all() as unknown as Diagnostic[];}
  get(id: string): Diagnostic | undefined { return this.db.prepare('SELECT * FROM diagnostic_errors WHERE id=?').get(id) as unknown as Diagnostic | undefined; }
  unread(user: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS count FROM diagnostic_errors WHERE lastAt > COALESCE((SELECT read_at FROM diagnostic_reads WHERE user_id=?),0)').get(user) as {count:number}).count;
  }
  read(user:number):void {this.db.prepare('INSERT INTO diagnostic_reads VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET read_at=excluded.read_at').run(user,Date.now());}
  resolve(id:string):void {this.db.prepare('UPDATE diagnostic_errors SET resolved=1 WHERE id=?').run(id);}
}
export function report(error:Diagnostic, environment: Record<string, string>): string {
  const info={...error,environment,possibleCause:'Not yet verified. Inspect the first exception and plugin compatibility.',steps:['Preserve a backup.','Check Java, Minecraft and plugin version requirements.','Review the full original log locally before changing configuration.'],sources:['https://docs.papermc.io/paper/troubleshooting/']};
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kingdactyl diagnostic</title><h1>'+escapeHtml(error.title)+'</h1><p>Local diagnostic; cause has not been verified by AI.</p><pre>'+escapeHtml(JSON.stringify(info,null,2))+'</pre></html>';
}
