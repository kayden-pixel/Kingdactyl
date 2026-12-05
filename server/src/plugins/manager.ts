import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type {
  InstalledPlugin,
  PluginInstallation,
  PluginProject,
  PluginSource,
  PluginVersion,
} from '../contract.js';
import { CurseForgeClient, CURSEFORGE_BUKKIT_CLASSES } from './curseforge.js';
import { ModrinthClient } from './modrinth.js';
import { BASELINE_GAME_VERSIONS, compareGameVersions, compareVersionNumbers } from './versions.js';
import { FileManager, FileAccessError } from '../files/manager.js';
import { randomUUID } from 'node:crypto';

/**
 * Manages plugins installed in the server's `plugins/` folder.
 *
 * Installed plugins are detected by reading each jar's `plugin.yml` or
 * `paper-plugin.yml` descriptor, so the panel reports what is really on
 * disk rather than what it thinks it installed.
 */
export class PluginManager {
  private readonly modrinth: ModrinthClient;
  private readonly curseforge: CurseForgeClient;

  /** Every Minecraft version the providers have reported so far. */
  private readonly observedGameVersions = new Set<string>();

  constructor(
    private readonly config: Config,
    private readonly db: Db,
  ) {
    this.modrinth = new ModrinthClient(config.modrinthUserAgent);
    this.curseforge = new CurseForgeClient(config.curseforgeApiKey);
  }

  get pluginsDir(): string {
    return new FileManager(this.config).resolve('plugins');
  }

  private pluginPath(name: string): string {
    if (
      name !== path.basename(name) ||
      /[\\:\0]/.test(name) ||
      !name.toLowerCase().endsWith('.jar')
    )
      throw new FileAccessError('Invalid plugin file name.', 400);
    return new FileManager(this.config).resolve('plugins/' + name);
  }

  get curseforgeAvailable(): boolean {
    return this.curseforge.available;
  }

  /**
   * Searches the requested source and annotates every result with
   * whether it is installed and whether an update exists.
   */
  async search(options: {
    query?: string;
    source?: PluginSource;
    gameVersion?: string;
    loader?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ projects: PluginProject[]; total: number }> {
    const installed = await this.listInstalled();
    const installedBySlug = new Map<string, InstalledPlugin>();
    for (const plugin of installed) {
      if (plugin.projectSlug) installedBySlug.set(plugin.projectSlug, plugin);
    }

    let projects: PluginProject[];
    let total: number;

    if (options.source === 'curseforge') {
      if (!this.curseforge.available) {
        throw new Error(
          'CurseForge is not configured. Set KINGDACTYL_CURSEFORGE_API_KEY to enable it.',
        );
      }
      const classId = options.loader
        ? (CURSEFORGE_BUKKIT_CLASSES[
            options.loader.toUpperCase() as keyof typeof CURSEFORGE_BUKKIT_CLASSES
          ] ?? CURSEFORGE_BUKKIT_CLASSES.Paper)
        : CURSEFORGE_BUKKIT_CLASSES.Paper;
      const result = await this.curseforge.search({
        query: options.query,
        gameVersion: options.gameVersion,
        classId,
        limit: options.limit,
        offset: options.offset,
      });
      projects = result.projects;
      total = result.total;
    } else {
      const result = await this.modrinth.search({
        query: options.query,
        gameVersion: options.gameVersion,
        loader: options.loader,
        limit: options.limit,
        offset: options.offset,
      });
      projects = result.projects;
      total = result.total;
    }

    for (const project of projects) {
      const installedPlugin = installedBySlug.get(project.slug);
      if (installedPlugin) {
        project.installed = true;
        project.installedVersion = installedPlugin.version;
        project.updateAvailable = this.isNewer(
          project.latestCompatibleVersion,
          installedPlugin.version,
        );
      }
    }

    await this.enrich(projects);

    return { projects, total };
  }

  /**
   * Fills in the details a search result does not carry.
   *
   * Modrinth's search endpoint returns project metadata only: it has no
   * loader list and no Minecraft versions. The panel therefore asks for the
   * version list of every project and derives the loaders, the supported
   * Minecraft versions, the newest compatible version and the dependencies
   * from it. Only versions that support a Bukkit-family loader are taken
   * into account, so a Forge or Fabric build is never offered.
   */
  private async enrich(projects: PluginProject[]): Promise<void> {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(6, projects.length) }, async () => {
      while (cursor < projects.length) {
        const index = cursor;
        cursor += 1;
        const project = projects[index];
        if (!project) continue;
        try {
          await this.enrichProject(project);
        } catch {
          // A project whose details cannot be read stays listed but without
          // version metadata instead of breaking the whole search.
        }
      }
    });
    await Promise.all(workers);
  }

  /** Adds loader, version and dependency information to one project. */
  private async enrichProject(project: PluginProject): Promise<void> {
    const versions =
      project.source === 'curseforge'
        ? await this.curseforge.files(Number(project.id))
        : await this.modrinth.versions(project.id);

    const compatible = versions.filter((version) => this.isCompatible(version));
    const loaders = new Set<string>();
    const gameVersions = new Set<string>();

    for (const version of compatible) {
      for (const loader of version.loaders) loaders.add(loader.toLowerCase());
      for (const gameVersion of version.gameVersions) {
        gameVersions.add(gameVersion);
        this.observedGameVersions.add(gameVersion);
      }
    }

    project.loaders = [...loaders];
    project.gameVersions = [...gameVersions].sort(compareGameVersions).reverse();

    // The newest compatible version is the one that supports the newest
    // Minecraft version, not simply the one published last.
    const newest = pickNewest(compatible);
    project.latestCompatibleVersion = newest?.versionNumber ?? null;
    project.dependencies = (newest?.dependencies ?? [])
      .filter((dependency) => dependency.type === 'required' || dependency.type === 'optional')
      .map((dependency) => ({ id: dependency.projectId, type: dependency.type }));
  }

  /**
   * Lists the Minecraft versions the panel can filter by.
   *
   * The list starts at 1.18 and is extended with every version the providers
   * report, so it always covers the versions players actually use.
   */
  async gameVersions(): Promise<string[]> {
    const versions = new Set(BASELINE_GAME_VERSIONS);
    for (const version of this.observedGameVersions) versions.add(version);
    return [...versions].sort(compareGameVersions).reverse();
  }
  /**
   * Lists every jar in the plugins folder together with the metadata read
   * from its descriptor.
   */
  async listInstalled(): Promise<InstalledPlugin[]> {
    const results: InstalledPlugin[] = [];

    let entries: string[];
    try {
      entries = await fs.readdir(this.pluginsDir);
    } catch {
      return results;
    }

    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith('.jar')) continue;

      const absolute = path.join(this.pluginsDir, entry);
      const stats = await fs.lstat(absolute).catch(() => null);
      if (!stats?.isFile()) continue;

      // A jar whose name starts with a dot is disabled in Paper.
      const enabled = !entry.startsWith('.');
      const descriptor = await this.readDescriptor(absolute);

      results.push({
        fileName: entry,
        name: descriptor.name,
        version: descriptor.version,
        main: descriptor.main,
        enabled,
        size: stats.size,
        modifiedAt: stats.mtime.toISOString(),
        source: null,
        projectSlug: null,
        restartRequired: true,
      });
    }

    results.sort((a, b) => a.fileName.localeCompare(b.fileName));
    return results;
  }

  /**
   * Reads name, version and main from a plugin's descriptor.
   *
   * The descriptor lives inside the jar, so the zip central directory is
   * parsed directly rather than extracting the whole file.
   */
  private async readDescriptor(jarPath: string): Promise<{
    name: string | null;
    version: string | null;
    main: string | null;
  }> {
    try {
      const yauzl = await import('yauzl');
      return await new Promise((resolve) => {
        yauzl.open(jarPath, { lazyEntries: true }, (error, zipfile) => {
          if (error || !zipfile) {
            resolve({ name: null, version: null, main: null });
            return;
          }

          let settled = false;
          let scanned = 0;
          let closed = false;
          let finalResult:
            { name: string | null; version: string | null; main: string | null } | undefined;
          let activeStream: import('node:stream').Readable | undefined;
          zipfile.once('close', () => {
            closed = true;
            if (finalResult) resolve(finalResult);
          });
          const timer = setTimeout(() => finish({ name: null, version: null, main: null }), 5000);
          const finish = (result: {
            name: string | null;
            version: string | null;
            main: string | null;
          }) => {
            if (settled) return;
            settled = true;
            finalResult = result;
            clearTimeout(timer);
            activeStream?.destroy();
            zipfile.close();
            if (closed) resolve(result);
          };

          zipfile.on('error', () => finish({ name: null, version: null, main: null }));

          zipfile.on('entry', (entry) => {
            if (++scanned > 50000) {
              finish({ name: null, version: null, main: null });
              return;
            }
            const name = entry.fileName.replace(/\\/g, '/');

            // Only the descriptor at the jar root is read.
            const isDescriptor =
              name === 'plugin.yml' || name === 'paper-plugin.yml' || name === 'bukkit.yml';
            if (!isDescriptor) {
              zipfile.readEntry();
              return;
            }

            if (entry.uncompressedSize > 1024 * 1024) {
              finish({ name: null, version: null, main: null });
              return;
            }

            zipfile.openReadStream(entry, (streamError, stream) => {
              if (streamError || !stream) {
                finish({ name: null, version: null, main: null });
                return;
              }
              const chunks: Buffer[] = [];
              activeStream = stream;
              let bytes = 0;
              stream.on('data', (chunk) => {
                bytes += (chunk as Buffer).length;
                if (bytes > 1024 * 1024) {
                  stream.destroy();
                  finish({ name: null, version: null, main: null });
                  return;
                }
                chunks.push(chunk as Buffer);
              });
              stream.on('error', () => finish({ name: null, version: null, main: null }));
              stream.on('end', () => {
                finish(parseDescriptor(Buffer.concat(chunks).toString('utf8')));
              });
            });
          });

          zipfile.on('end', () => finish({ name: null, version: null, main: null }));
          zipfile.readEntry();
        });
      });
    } catch {
      return { name: null, version: null, main: null };
    }
  }

  /** Lists the versions of a project that are compatible with this server. */
  async versions(source: PluginSource, projectId: string): Promise<PluginVersion[]> {
    const versions =
      source === 'curseforge'
        ? await this.curseforge.files(Number(projectId))
        : await this.modrinth.versions(projectId);

    return versions.filter((version) => this.isCompatible(version));
  }

  /**
   * Checks whether a version supports a Bukkit-family loader.
   *
   * A version that supports none of the Bukkit loaders is never offered,
   * so a Forge or Fabric build can never be installed on the Paper server.
   */
  isCompatible(version: PluginVersion): boolean {
    if (version.loaders.length === 0) return false;
    return version.loaders.some((loader) =>
      ['bukkit', 'spigot', 'paper', 'purpur', 'folia'].includes(loader.toLowerCase()),
    );
  }

  /**
   * Installs a plugin version and any required dependencies.
   *
   * The artifact's checksums are verified before it is written to disk.
   */
  async install(options: {
    source: PluginSource;
    projectId: string;
    /** The project slug, when the caller knows it. */
    projectSlug?: string | null;
    versionId: string;
    actor: string;
  }): Promise<{ installed: string[]; restartRequired: boolean }> {
    const installedFiles: string[] = [];
    const visited = new Set<string>();

    const installOne = async (
      source: PluginSource,
      projectId: string,
      versionId: string,
    ): Promise<void> => {
      const key = `${source}:${projectId}:${versionId}`;
      if (visited.has(key)) return;
      visited.add(key);

      let version: PluginVersion | undefined;
      if (source === 'curseforge') {
        const files = await this.curseforge.files(Number(projectId));
        version = files.find((file) => file.id === versionId);
      } else {
        version = await this.modrinth.version(versionId);
      }

      if (!version) {
        throw new Error(`Version ${versionId} was not found for project ${projectId}.`);
      }
      if (!this.isCompatible(version)) {
        throw new Error(
          `Version ${version.versionNumber} does not support a Bukkit-family loader and cannot be installed on this server.`,
        );
      }

      // Install required dependencies first.
      for (const dependency of version.dependencies) {
        if (dependency.type !== 'required' || !dependency.projectId) continue;
        if (dependency.versionId) {
          await installOne(source, dependency.projectId, dependency.versionId);
        }
      }

      const download =
        source === 'curseforge'
          ? await this.curseforge.download(Number(versionId))
          : await this.modrinth.download(version);

      this.pluginPath(download.fileName);
      await fs.mkdir(this.pluginsDir, { recursive: true });
      await new FileManager(this.config).saveUpload(
        'plugins/' + download.fileName,
        download.buffer,
        false,
      );

      installedFiles.push(download.fileName);
      // The project the jar came from is recorded, so the updater can find
      // the project later and offer a newer version. CurseForge is addressed
      // by its numeric class id, Modrinth by its slug.
      const project =
        source === 'curseforge' ? options.projectId : (options.projectSlug ?? options.projectId);
      this.recordInstallation(
        download.fileName,
        project,
        source,
        version.versionNumber,
        'install',
        options.actor,
        true,
        null,
      );
    };

    await installOne(options.source, options.projectId, options.versionId);
    return { installed: installedFiles, restartRequired: true };
  }

  /** Installs a manually uploaded jar after validating it. */
  async installUpload(
    fileName: string,
    buffer: Buffer,
    actor: string,
    overwrite = false,
  ): Promise<{ fileName: string }> {
    if (!fileName.toLowerCase().endsWith('.jar')) {
      throw new Error('Only .jar files can be installed as plugins.');
    }
    if (buffer.length === 0) {
      throw new Error('The uploaded file is empty.');
    }
    // A jar always starts with the ZIP local file header signature.
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error('The uploaded file is not a valid JAR archive.');
    }

    await fs.mkdir(this.pluginsDir, { recursive: true });
    const destination = this.pluginPath(fileName);
    const temporary = destination + '.upload-' + randomUUID();
    try {
      await fs.writeFile(temporary, buffer, { flag: 'wx' });
      const descriptor = await this.readDescriptor(temporary);
      if (!descriptor.name || !descriptor.main)
        throw new Error('JAR must contain a valid Bukkit or Paper plugin descriptor.');
      const previous = await this.readDescriptor(destination);
      await new FileManager(this.config).saveUpload(
        'plugins/' + fileName,
        buffer,
        overwrite,
        (backup) => {
          this.db
            .prepare(
              'INSERT INTO plugin_backups (file_name,backup_path,version,source,reason,created_at,actor) VALUES(?,?,?,?,?,?,?)',
            )
            .run(
              fileName,
              backup,
              previous.version,
              'local',
              'before confirmed upload replacement',
              new Date().toISOString(),
              actor,
            );
        },
      );
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }

    this.recordInstallation(
      path.basename(fileName),
      null,
      'local',
      null,
      'install',
      actor,
      true,
      createHash('sha256').update(buffer).digest('hex'),
    );

    return { fileName: path.basename(fileName) };
  }

  /** Enables a plugin by renaming it out of the disabled prefix. */
  async enable(fileName: string, actor: string): Promise<string> {
    return this.setEnabled(fileName, true, actor);
  }

  /** Disables a plugin by prefixing its file name with a dot. */
  async disable(fileName: string, actor: string): Promise<string> {
    return this.setEnabled(fileName, false, actor);
  }

  private async setEnabled(fileName: string, enabled: boolean, actor: string): Promise<string> {
    this.pluginPath(fileName);
    const safeName = path.basename(fileName);
    if (!safeName.toLowerCase().endsWith('.jar')) {
      throw new Error('Invalid plugin file name.');
    }

    const current = this.pluginPath(safeName);
    const alternative = path.join(
      this.pluginsDir,
      enabled ? `.${safeName}` : safeName.replace(/^\./, ''),
    );

    // The jar may already be in the opposite state.
    const source = fsSync.existsSync(current) ? current : alternative;
    if (!fsSync.existsSync(source)) {
      throw new Error(`Plugin ${safeName} was not found.`);
    }

    const target = path.join(
      this.pluginsDir,
      enabled
        ? path.basename(source).replace(/^\./, '')
        : `.${path.basename(source).replace(/^\./, '')}`,
    );

    await new FileManager(this.config).rename(
      'plugins/' + path.basename(source),
      'plugins/' + path.basename(target),
    );
    this.recordInstallation(
      path.basename(target),
      null,
      'local',
      null,
      enabled ? 'enable' : 'disable',
      actor,
      true,
      null,
    );
    return path.basename(target);
  }

  /** Removes a plugin jar from the plugins folder. */
  async remove(fileName: string, actor: string): Promise<void> {
    this.pluginPath(fileName);
    const safeName = path.basename(fileName);
    if (!safeName.toLowerCase().endsWith('.jar')) {
      throw new Error('Invalid plugin file name.');
    }

    const entries = await fs.readdir(this.pluginsDir).catch(() => []);
    const match = entries.find((entry) => entry.replace(/^\./, '') === safeName);
    if (!match) throw new Error(`Plugin ${safeName} was not found.`);

    await new FileManager(this.config).remove('plugins/' + match);
    this.recordInstallation(safeName, null, 'local', null, 'remove', actor, true, null);
  }

  recordInstallation(
    fileName: string,
    projectSlug: string | null,
    source: PluginSource,
    version: string | null,
    action: PluginInstallation['action'],
    actor: string,
    success: boolean,
    message: string | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO plugin_installs (file_name, project_slug, source, version, action, actor, created_at, success, message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        fileName,
        projectSlug,
        source,
        version,
        action,
        actor,
        new Date().toISOString(),
        success ? 1 : 0,
        message,
      );
  }

  /** Reads installation history from the database. */
  history(limit = 100): PluginInstallation[] {
    const rows = this.db
      .prepare(
        `SELECT id, file_name, project_slug, source, version, action, actor, created_at, success, message
           FROM plugin_installs ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as {
      id: number;
      file_name: string;
      project_slug: string | null;
      source: string;
      version: string | null;
      action: string;
      actor: string;
      created_at: string;
      success: number;
      message: string | null;
    }[];

    return rows.map((row) => ({
      id: row.id,
      fileName: row.file_name,
      projectSlug: row.project_slug,
      source: row.source as PluginSource,
      version: row.version,
      action: row.action as PluginInstallation['action'],
      actor: row.actor,
      createdAt: row.created_at,
      success: row.success === 1,
      message: row.message,
    }));
  }

  /** Compares two version strings. Returns true when `candidate` is newer. */
  private isNewer(candidate: string | null, current: string | null): boolean {
    if (!candidate || !current) return false;
    return compareVersions(candidate, current) > 0;
  }
}

/** Compares dotted version strings numerically, segment by segment. */
export function compareVersions(a: string, b: string): number {
  const parse = (value: string): number[] =>
    value
      .replace(/^v/i, '')
      .split(/[.\-+]/)
      .map((segment) => Number.parseInt(segment, 10))
      .map((number) => (Number.isFinite(number) ? number : 0));

  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);

  for (let index = 0; index < length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    if (leftValue !== rightValue) return leftValue - rightValue;
  }
  return 0;
}

/**
 * Reads name, version and main from a plugin descriptor's YAML source.
 *
 * Only the top-level scalar keys are needed, so the document is scanned
 * line by line instead of pulling in a full YAML parser for one file.
 */
function parseDescriptor(source: string): {
  name: string | null;
  version: string | null;
  main: string | null;
} {
  const result: { name: string | null; version: string | null; main: string | null } = {
    name: null,
    version: null,
    main: null,
  };

  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (/^\s/.test(line)) continue; // nested keys are not top-level
    const match = /^(name|version|main):\s*(.+)$/.exec(line);
    if (!match) continue;

    const key = match[1] as 'name' | 'version' | 'main';
    let value = (match[2] ?? '').trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }

  return result;
}

/**
 * Picks the version a player should install.
 *
 * Providers list versions by publication date, so the first entry is not
 * necessarily the newest release. The version that supports the newest
 * Minecraft version wins, and the version number breaks a tie.
 */
export function pickNewest(versions: PluginVersion[]): PluginVersion | undefined {
  const newestGameVersion = (version: PluginVersion): string =>
    version.gameVersions.reduce(
      (newest, candidate) => (compareGameVersions(candidate, newest) > 0 ? candidate : newest),
      '',
    );

  let best: PluginVersion | undefined;
  let bestGameVersion = '';
  let bestVersionNumber = '';

  for (const version of versions) {
    const gameVersion = newestGameVersion(version);
    const isBetter =
      best === undefined ||
      compareGameVersions(gameVersion, bestGameVersion) > 0 ||
      (gameVersion === bestGameVersion &&
        compareVersionNumbers(version.versionNumber, bestVersionNumber) > 0);

    if (isBetter) {
      best = version;
      bestGameVersion = gameVersion;
      bestVersionNumber = version.versionNumber;
    }
  }

  return best;
}
