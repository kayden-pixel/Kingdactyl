import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import yauzl from 'yauzl';
import type { Config } from '../config.js';
import type { FileContent, FileEntry, FileListing } from '../contract.js';

/**
 * File manager confined to the Minecraft server directory.
 *
 * Every path that arrives from a client is resolved against the server
 * root and then checked to confirm it stays inside it. Symlinks are
 * resolved before the check, so a link pointing outside the server
 * directory cannot be used to escape.
 */
export class FileManager {
  private readonly root: string;

  constructor(private readonly config: Config) {
    this.root = path.resolve(config.serverDir);
  }

  get rootPath(): string {
    return this.root;
  }

  /**
   * Resolves a client-supplied relative path to an absolute path inside
   * the server directory.
   *
   * Throws when the path escapes the root, whether by traversal, absolute
   * path, or symlink.
   */
  resolve(relative: string): string {
    if (typeof relative !== 'string') {
      throw new FileAccessError('Invalid path.', 400);
    }

    const cleaned = relative.replace(/\\/g, '/').replace(/^\/+/, '');
    if (cleaned.includes('\0')) {
      throw new FileAccessError('Invalid path.', 400);
    }

    const target = path.resolve(this.root, cleaned);

    // Reject traversal before touching the filesystem.
    const relativeToRoot = path.relative(this.root, target);
    if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
      throw new FileAccessError('Path is outside the server directory.', 403);
    }

    // Then check the real path, which catches symlinks pointing outside.
    let real: string;
    try {
      real = fsSync.realpathSync(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        // The file does not exist yet. Its parent must still be inside the
        // root, and the parent chain is checked for symlinks below.
        let parent = path.dirname(target);
        while (!fsSync.existsSync(parent) && parent !== path.dirname(parent)) parent = path.dirname(parent);
        let realParent: string;
        try {
          realParent = fsSync.realpathSync(parent);
        } catch {
          throw new FileAccessError('Path does not exist.', 404);
        }
        const parentRelative = path.relative(this.root, realParent);
        if (parentRelative.startsWith('..') || path.isAbsolute(parentRelative)) {
          throw new FileAccessError('Path is outside the server directory.', 403);
        }
        return target;
      }
      throw new FileAccessError('Unable to access path.', 400);
    }

    const realRelative = path.relative(this.root, real);
    if (realRelative.startsWith('..') || path.isAbsolute(realRelative)) {
      throw new FileAccessError('Path is outside the server directory.', 403);
    }

    return target;
  }

  /** Converts an absolute path back into a server-relative path. */
  toRelative(absolute: string): string {
    const relative = path.relative(this.root, absolute).replace(/\\/g, '/');
    return relative === '' ? '' : relative;
  }

  async list(relative: string): Promise<FileListing> {
    const absolute = this.resolve(relative);
    const entries = await fs.readdir(absolute, { withFileTypes: true });
    const results: FileEntry[] = [];

    for (const entry of entries) {
      const child = path.join(absolute, entry.name);
      let size = 0;
      let modifiedAt = new Date(0).toISOString();
      let type: FileEntry['type'] = 'file';
      let linkTarget: string | undefined;

      try {
        const stats = await fs.stat(child);
        size = stats.size;
        modifiedAt = stats.mtime.toISOString();
      } catch {
        // A broken symlink still deserves to be listed.
      }

      if (entry.isSymbolicLink()) {
        type = 'symlink';
        try {
          linkTarget = await fs.readlink(child);
        } catch {
          linkTarget = undefined;
        }
      } else if (entry.isDirectory()) {
        type = 'directory';
      }

      results.push({
        name: entry.name,
        path: this.toRelative(child),
        type,
        size,
        modifiedAt,
        ...(linkTarget !== undefined ? { linkTarget } : {}),
      });
    }

    results.sort((a, b) => {
      if (a.type === 'directory' && b.type !== 'directory') return -1;
      if (b.type === 'directory' && a.type !== 'directory') return 1;
      return a.name.localeCompare(b.name);
    });

    return { path: this.toRelative(absolute), entries: results };
  }

  async read(relative: string, maxBytes = 2 * 1024 * 1024): Promise<FileContent> {
    const absolute = this.resolve(relative);
    const stats = await fs.stat(absolute).catch(() => null);
    if (!stats) throw new FileAccessError('File not found.', 404);
    if (!stats.isFile()) throw new FileAccessError('Path is not a file.', 400);

    const truncated = stats.size > maxBytes;
    const handle = await fs.open(absolute, 'r');
    try {
      const buffer = Buffer.alloc(truncated ? maxBytes : stats.size);
      await handle.read(buffer, 0, buffer.length, 0);
      const content = buffer.toString('utf8');
      return {
        path: this.toRelative(absolute),
        content,
        size: stats.size,
        modifiedAt: stats.mtime.toISOString(),
        language: detectLanguage(absolute),
        truncated,
      };
    } finally {
      await handle.close();
    }
  }

  /** Writes a file, creating a recoverable backup of the previous content. */
  async write(relative: string, content: string): Promise<string | null> {
    const absolute = this.resolve(relative);
    let backupPath: string | null = null;

    const exists = await fs.stat(absolute).catch(() => null);
    if (exists?.isFile()) {
      backupPath = await this.createBackup(absolute);
    }

    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await this.atomicWrite(absolute, Buffer.from(content, 'utf8'));
    return backupPath;
  }

  /** Copies the current file into the panel backup area. */
  async createBackup(absolute: string): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const relative = this.toRelative(absolute).replace(/[/\\]/g, '_');
    const backupName = `${relative}.${stamp}.bak`;
    const backupPath = path.join(this.config.dataDir, 'config-backups', backupName);

    await fs.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.copyFile(absolute, backupPath);
    return backupPath;
  }

  async mkdir(relative: string): Promise<void> {
    const absolute = this.resolve(relative);
    if (await fs.stat(absolute).catch(() => null)) {
      throw new FileAccessError('A file or folder with that name already exists.', 409);
    }
    await fs.mkdir(absolute, { recursive: true });
  }

  async rename(from: string, to: string): Promise<void> {
    const source = this.resolve(from);
    const destination = this.resolve(to);
    if (source === destination) return;
    if (await fs.lstat(destination).catch(() => null)) throw new FileAccessError('Destination already exists.', 409);
    if (destination.startsWith(source + path.sep)) throw new FileAccessError('Cannot move a folder inside itself.', 400);
    if (await fs.stat(source).catch(() => null)) {
      await fs.rename(source, destination);
    } else {
      throw new FileAccessError('Source path not found.', 404);
    }
  }

  async move(from: string, to: string): Promise<void> {
    const source = this.resolve(from);
    const destination = this.resolve(to);
    if (source === destination) return;
    if (await fs.lstat(destination).catch(() => null)) throw new FileAccessError('Destination already exists.', 409);
    if (destination.startsWith(source + path.sep)) throw new FileAccessError('Cannot move a folder inside itself.', 400);
    if (!(await fs.stat(source).catch(() => null))) {
      throw new FileAccessError('Source path not found.', 404);
    }
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.rename(source, destination);
  }

  async remove(relative: string): Promise<void> {
    const absolute = this.resolve(relative);
    const stats = await fs.stat(absolute).catch(() => null);
    if (!stats) throw new FileAccessError('Path not found.', 404);

    if (stats.isDirectory()) {
      const contents = await fs.readdir(absolute);
      if (contents.length > 0) {
        throw new FileAccessError('The folder is not empty.', 409);
      }
      await fs.rmdir(absolute);
      return;
    }
    await fs.unlink(absolute);
  }

  async readBinary(relative: string): Promise<{ buffer: Buffer; name: string; size: number }> {
    const absolute = this.resolve(relative);
    const stats = await fs.stat(absolute).catch(() => null);
    if (!stats || !stats.isFile()) throw new FileAccessError('File not found.', 404);
    const buffer = await fs.readFile(absolute);
    return { buffer, name: path.basename(absolute), size: stats.size };
  }

  async saveUpload(relative: string, buffer: Buffer, overwrite = false, onBackup?: (backupPath:string)=>void): Promise<string> {
    const absolute = this.resolve(relative);
    if (path.basename(absolute).includes('/')) {
      throw new FileAccessError('Invalid file name.', 400);
    }
    const existing = await fs.lstat(absolute).catch(() => null);
    if (existing && !overwrite) throw new FileAccessError('File already exists. Confirm replacement.', 409);
    if (existing && !existing.isFile()) throw new FileAccessError('Only regular files may be replaced.', 409);
    if (existing) {const backup=await this.createBackup(absolute);onBackup?.(backup);}
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    this.resolve(relative);
    await this.atomicWrite(absolute, buffer, overwrite);
    return absolute;
  }

  private async atomicWrite(absolute: string, buffer: Buffer, overwrite = true): Promise<void> {
    const temporary = absolute + '.upload-' + randomUUID();
    try {
      await fs.writeFile(temporary, buffer, { flag: 'wx' });
      if (overwrite) await fs.rename(temporary, absolute);
      else {
        try { await fs.link(temporary, absolute); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new FileAccessError('File already exists. Confirm replacement.', 409);
          throw error;
        }
      }
    } finally { await fs.unlink(temporary).catch(() => undefined); }
  }

  /** Recursively searches for files whose name contains the query. */
  async search(query: string, baseRelative = '', limit = 200): Promise<FileEntry[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const base = this.resolve(baseRelative);
    const results: FileEntry[] = [];

    const walk = async (dir: string): Promise<void> => {
      if (results.length >= limit) return;
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (results.length >= limit) return;
        const child = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(child);
        } else if (entry.name.toLowerCase().includes(needle)) {
          const stats = await fs.stat(child).catch(() => null);
          results.push({
            name: entry.name,
            path: this.toRelative(child),
            type: entry.isSymbolicLink() ? 'symlink' : 'file',
            size: stats?.size ?? 0,
            modifiedAt: stats?.mtime.toISOString() ?? new Date(0).toISOString(),
          });
        }
      }
    };

    await walk(base);
    return results;
  }

  /**
   * Extracts a ZIP archive into a target directory.
   *
   * Archive entries that would escape the target directory, contain an
   * absolute path, or use a symlink are rejected, which prevents a
   * malicious archive from writing outside the server directory.
   */
  async extractArchive(archiveRelative: string, targetRelative: string): Promise<number> {
    const archivePath = this.resolve(archiveRelative);
    const targetDir = this.resolve(targetRelative);

    if (!archivePath.toLowerCase().endsWith('.zip')) {
      throw new FileAccessError('Only ZIP archives can be extracted.', 400);
    }
    await fs.mkdir(targetDir, { recursive: true });

    const targetReal = fsSync.realpathSync(targetDir);
    let extracted = 0;
    let expandedBytes = 0;
    let entries = 0;

    await new Promise<void>((resolve, reject) => {
      yauzl.open(archivePath, { lazyEntries: true }, (openError, zipfile) => {
        if (openError || !zipfile) {
          reject(new FileAccessError('Unable to read the archive.', 400));
          return;
        }

        zipfile.on('error', reject);

        zipfile.on('entry', (entry: yauzl.Entry) => {
          expandedBytes += entry.uncompressedSize;
          if (++entries > 4096 || expandedBytes > 512 * 1024 * 1024) {
            zipfile.close(); reject(new FileAccessError('Archive exceeds extraction limits.', 400)); return;
          }
          const entryName = entry.fileName.replace(/\\/g, '/');

          // Reject absolute paths and traversal.
          if (entryName.startsWith('/') || /^[a-zA-Z]:/.test(entryName)) {
            zipfile.close();
            reject(new FileAccessError('Archive contains an unsafe path.', 400));
            return;
          }

          const destination = path.resolve(targetDir, entryName);
          try { this.resolve(this.toRelative(destination)); }
          catch (error) { zipfile.close(); reject(error); return; }
          const relative = path.relative(targetReal, destination);
          if (relative.startsWith('..') || path.isAbsolute(relative)) {
            zipfile.close();
            reject(new FileAccessError('Archive contains an unsafe path.', 400));
            return;
          }

          // Symlinks are not extracted; a malicious archive could otherwise
          // plant a link that later escapes the directory.
          const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
          if ((mode & 0xf000) === 0xa000) {
            zipfile.readEntry();
            return;
          }

          zipfile.openReadStream(entry, (streamError, stream) => {
            if (streamError || !stream) {
              zipfile.close();
              reject(new FileAccessError(`Unable to read ${entryName} from the archive.`, 400));
              return;
            }

            if (entryName.endsWith('/')) {
              fs.mkdir(destination, { recursive: true })
                .then(() => zipfile.readEntry())
                .catch(reject);
              return;
            }

            fs.mkdir(path.dirname(destination), { recursive: true })
              .then(() => {
                // Refuse replacement and final symlink traversal. Caller must move old files first.
                const out = fsSync.createWriteStream(destination, { flags: 'wx' });
                stream.pipe(out);
                out.on('close', () => {
                  extracted += 1;
                  zipfile.readEntry();
                });
                out.on('error', reject);
              })
              .catch(reject);
          });
        });

        zipfile.on('end', () => resolve());
        zipfile.readEntry();
      });
    });

    return extracted;
  }
}

export class FileAccessError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = 'FileAccessError';
  }
}

/** Detects the syntax highlighting language from a file extension. */
export function detectLanguage(filePath: string): FileContent['language'] {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case '.yml':
    case '.yaml':
      return 'yaml';
    case '.json':
      return 'json';
    case '.properties':
      return 'properties';
    case '.txt':
    case '.conf':
    case '.toml':
      return 'text';
    default:
      return 'unknown';
  }
}

/** SHA-256 checksum of a buffer, used to verify downloads. */
export function checksum(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}
