import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { list as listTar, extract as extractTar } from 'tar';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { Backup } from '../contract.js';
import type { MinecraftController } from '../minecraft/controller.js';

/**
 * Backup manager.
 *
 * Backups are tar archives of the server directory. The archive is
 * streamed through `tar` so a large world does not need to fit in memory.
 * Retention is enforced after every backup so storage never grows without
 * bound.
 */
export class BackupManager {
  constructor(
    private readonly config: Config,
    private readonly db: Db,
    private readonly controller: MinecraftController,
  ) {}

  /**
   * Directories excluded from backups.
   *
   * These hold transient data that would bloat an archive without making
   * it more recoverable.
   */
  private static readonly EXCLUDES = [
    'cache',
    'logs',
    'crash-reports',
    'libraries',
    'versions',
    '.kingdactyl-process.lock',
  ];

  /** Creates a backup now. */
  async create(options: {
    origin: 'manual' | 'scheduled';
    includesWorlds: boolean;
    prune?: boolean;
  }): Promise<Backup> {
    return this.controller.runOfflineMaintenance(() => this.createExclusive(options));
  }

  private async createExclusive(options: {
    origin: 'manual' | 'scheduled';
    includesWorlds: boolean;
    prune?: boolean;
  }): Promise<Backup> {
    if (!options.includesWorlds)
      throw new Error('Only complete world-inclusive backups are supported.');
    if (this.controller.currentState !== 'offline' && this.controller.currentState !== 'crashed') {
      throw new Error('Stop Minecraft before creating a consistent backup.');
    }
    const nested = path.relative(this.config.serverDir, this.config.backupDir);
    if (nested === '' || (!nested.startsWith('..') && !path.isAbsolute(nested)))
      throw new Error('Backup directory must be outside the Minecraft directory.');
    const id = randomUUID();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `backup-${stamp}.tar.gz`;
    const archivePath = path.join(this.config.backupDir, fileName);

    await fs.mkdir(this.config.backupDir, { recursive: true, mode: 0o700 });
    const actualServer = await fs.realpath(this.config.serverDir),
      actualBackup = await fs.realpath(this.config.backupDir);
    const actualRelative = path.relative(actualServer, actualBackup);
    if (
      actualRelative === '' ||
      (!actualRelative.startsWith('..') && !path.isAbsolute(actualRelative))
    )
      throw new Error('Backup directory resolves inside the Minecraft directory.');
    await fs.writeFile(archivePath, Buffer.alloc(0), { flag: 'wx', mode: 0o600 });

    const startedAt = Date.now();

    // The controller holds an offline maintenance guard throughout the operation.
    const args = ['-czf', archivePath, '-C', this.config.serverDir];
    for (const exclude of BackupManager.EXCLUDES) {
      args.push(`--exclude=${exclude}`);
    }
    args.push('.');

    await runCommand('tar', args);

    const stats = await fs.stat(archivePath);
    const checksum = await this.checksum(archivePath);

    const durationSeconds = (Date.now() - startedAt) / 1000;

    const backup: Backup = {
      id,
      fileName,
      size: stats.size,
      createdAt: new Date().toISOString(),
      origin: options.origin,
      includesWorlds: options.includesWorlds,
      checksum,
      durationSeconds,
    };

    this.db
      .prepare(
        `INSERT INTO backups (id, file_name, size, created_at, origin, includes_worlds, checksum, duration_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        backup.id,
        backup.fileName,
        backup.size,
        backup.createdAt,
        backup.origin,
        backup.includesWorlds ? 1 : 0,
        backup.checksum,
        backup.durationSeconds,
      );

    if (options.prune !== false) await this.prune();

    return backup;
  }

  /** Lists the stored backups, newest first. */
  list(): { backups: Backup[]; totalSize: number; retentionDays: number } {
    const rows = this.db
      .prepare(
        `SELECT id, file_name, size, created_at, origin, includes_worlds, checksum, duration_seconds
           FROM backups ORDER BY created_at DESC`,
      )
      .all() as unknown as {
      id: string;
      file_name: string;
      size: number;
      created_at: string;
      origin: string;
      includes_worlds: number;
      checksum: string | null;
      duration_seconds: number | null;
    }[];

    const backups: Backup[] = rows.map((row) => ({
      id: row.id,
      fileName: row.file_name,
      size: row.size,
      createdAt: row.created_at,
      origin: row.origin as 'manual' | 'scheduled',
      includesWorlds: row.includes_worlds === 1,
      checksum: row.checksum,
      durationSeconds: row.duration_seconds,
    }));

    return {
      backups,
      totalSize: backups.reduce((sum, backup) => sum + backup.size, 0),
      retentionDays: this.config.backupRetentionDays,
    };
  }

  /** Absolute path of a backup archive. */
  pathFor(id: string): string | null {
    const row = this.db.prepare('SELECT file_name FROM backups WHERE id = ?').get(id) as
      { file_name: string } | undefined;
    if (!row) return null;
    if (
      path.basename(row.file_name) !== row.file_name ||
      row.file_name.includes('\\') ||
      row.file_name.includes(':')
    )
      return null;
    return path.join(this.config.backupDir, row.file_name);
  }

  /**
   * Restores a backup over the server directory.
   *
   * The server must be stopped: restoring while it runs would corrupt the
   * world as the server writes to it.
   */
  async restore(id: string): Promise<void> {
    return this.controller.runOfflineMaintenance(() => this.restoreExclusive(id));
  }

  private async restoreExclusive(id: string): Promise<void> {
    if (this.controller.currentState !== 'offline' && this.controller.currentState !== 'crashed') {
      throw new Error('Stop the Minecraft server before restoring a backup.');
    }

    const archivePath = this.pathFor(id);
    if (!archivePath || !fsSync.existsSync(archivePath)) {
      throw new Error('That backup archive is no longer available.');
    }

    const record = this.db
      .prepare('SELECT checksum, includes_worlds FROM backups WHERE id = ?')
      .get(id) as { checksum: string | null; includes_worlds: number } | undefined;
    if (!record?.checksum || (await this.checksum(archivePath)) !== record.checksum)
      throw new Error('Backup checksum verification failed.');
    if (!record.includes_worlds)
      throw new Error('Partial/legacy archives require a separately reviewed restoration.');
    const server = path.resolve(this.config.serverDir);
    const dataRelative = path.relative(server, path.resolve(this.config.dataDir));
    if (
      server === path.dirname(server) ||
      dataRelative === '' ||
      (!dataRelative.startsWith('..') && !path.isAbsolute(dataRelative)) ||
      (await fs.realpath(server)) !== server
    ) {
      throw new Error(
        'Restore requires a dedicated, non-symlink Minecraft directory with panel data outside it.',
      );
    }
    let count = 0,
      expanded = 0;
    await listTar({
      file: archivePath,
      strict: true,
      onEntry: (entry) => {
        const name = entry.path.replace(/^\.\//, '');
        if (
          ++count > 1000000 ||
          (expanded += entry.size) > Math.max(this.config.backupMaxBytes * 4, 1024 ** 3) ||
          name.includes('\\') ||
          name.includes(':') ||
          name.startsWith('/') ||
          name.split('/').includes('..') ||
          name.split('/').includes('.kingdactyl-process.lock') ||
          !['File', 'Directory', 'OldFile', 'ContiguousFile'].includes(entry.type)
        ) {
          throw new Error(
            'Archive has unsafe paths, links, unsupported entries or excessive size.',
          );
        }
      },
    });
    // Extract fully before touching the original directory. Never overlay a live tree.
    const staged = await fs.mkdtemp(path.join(path.dirname(server), '.kingdactyl-restore-'));
    const previous = path.join(path.dirname(server), `.kingdactyl-before-restore-${randomUUID()}`);
    try {
      await extractTar({
        file: archivePath,
        cwd: staged,
        strict: true,
        preservePaths: false,
        preserveOwner: false,
      });
      await this.createExclusive({ origin: 'manual', includesWorlds: true, prune: false });
      this.controller.prepareReplacementDirectory(staged);
      await fs.rename(server, previous);
      try {
        await fs.rename(staged, server);
      } catch (error) {
        await fs.rename(previous, server);
        throw error;
      }
      // Retain the old directory for explicit owner-reviewed cleanup after validation.
    } finally {
      await fs.rm(staged, { recursive: true, force: true });
    }
  }

  /** Deletes a backup archive and its record. */
  async remove(id: string): Promise<void> {
    const archivePath = this.pathFor(id);
    if (archivePath) {
      await fs.unlink(archivePath).catch(() => undefined);
    }
    this.db.prepare('DELETE FROM backups WHERE id = ?').run(id);
  }

  /**
   * Removes backups that are older than the retention window, and any
   * surplus backups when the total size exceeds the configured maximum.
   */
  async prune(): Promise<number> {
    const cutoff = Date.now() - this.config.backupRetentionDays * 24 * 60 * 60_000;
    const rows = this.db
      .prepare('SELECT id, size, created_at FROM backups ORDER BY created_at ASC')
      .all() as unknown as { id: string; size: number; created_at: string }[];

    let removed = 0;
    let total = rows.reduce((sum, row) => sum + row.size, 0);

    for (const row of rows) {
      const age = new Date(row.created_at).getTime();
      if (age < cutoff || total > this.config.backupMaxBytes) {
        await this.remove(row.id).catch(() => undefined);
        total -= row.size;
        removed += 1;
      }
    }

    return removed;
  }

  private async checksum(filePath: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of fsSync.createReadStream(filePath)) hash.update(chunk);
    return hash.digest('hex');
  }
}

/** Runs a command and rejects when it exits non-zero. */
export function runCommand(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16_384);
    });
    child.on('error', (error) => {
      reject(new Error(`${command} could not run: ${error.message}`));
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${command} exited with code ${code}. ${stderr.trim()}`));
      }
    });
  });
}
