import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
/** Stores only hashes of startup inputs, never configuration values or credentials. */
export class AppliedState {
  private applied: Record<string, string> = {};
  private candidate: Record<string, string> | null = null;
  constructor(private readonly root: string, private readonly file: string) {
    try { this.applied = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first boot */ }
  }
  private hash(relative: string): string {
    try { return createHash('sha256').update(fs.readFileSync(path.join(this.root, relative))).digest('hex'); }
    catch { return 'absent'; }
  }
  beforeChange(relative: string): void {
    if (!(relative in this.applied)) {
      this.applied[relative] = this.hash(relative);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.applied), { mode: 0o600 });
    }
  }
  begin(paths: string[]): void { this.candidate = { __verified: 'yes', ...Object.fromEntries(paths.map(p => [p, this.hash(p)])) }; }
  verifiedOnline(): void {
    if (!this.candidate) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(this.candidate), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    this.applied = this.candidate; this.candidate = null;
  }
  changed(relative: string): boolean { return relative in this.applied ? this.applied[relative] !== this.hash(relative) : this.applied.__verified === 'yes' && this.hash(relative) !== 'absent'; }
}
