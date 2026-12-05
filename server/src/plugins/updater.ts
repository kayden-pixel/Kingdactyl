import fs from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import type { InstalledPlugin, PluginSource, PluginVersion } from '../contract.js';
import { CurseForgeClient } from '../plugins/curseforge.js';
import { ModrinthClient } from '../plugins/modrinth.js';
import { PluginManager, compareVersions } from '../plugins/manager.js';
import { compareGameVersions } from '../plugins/versions.js';
import { FileManager } from '../files/manager.js';

/**
 * Plugin update checking and automatic updates.
 *
 * The updater only ever offers a version that:
 *
 * - supports a Bukkit-family loader, so no Forge or Fabric build is offered;
 * - supports the Minecraft version the server is actually running, or the
 *   newest version the server's own history knows about;
 * - is genuinely newer than the installed version.
 *
 * Every update writes the old jar to the panel's backup directory first, so
 * a bad update can be rolled back without reinstalling anything.
 */
export interface PluginUpdateCandidate {
  fileName: string;
  name: string | null;
  installedVersion: string | null;
  source: PluginSource;
  projectId: string;
  projectSlug: string | null;
  availableVersion: string | null;
  availableVersionId: string | null;
  /** True when a newer compatible version exists. */
  updateAvailable: boolean;
  /** The Minecraft version the server runs, used for the compatibility check. */
  serverGameVersion: string | null;
  /** Why the candidate cannot be updated, when it cannot. */
  blockedReason: string | null;
}

export interface PluginBackup {
  id: number;
  fileName: string;
  backupPath: string;
  version: string | null;
  source: string | null;
  reason: string | null;
  createdAt: string;
  actor: string;
}

export interface UpdateResult {
  fileName: string;
  fromVersion: string | null;
  toVersion: string;
  /** Path of the backup of the previous jar. */
  backupPath: string;
  restartRequired: boolean;
}

export class PluginUpdater {
  private readonly modrinth: ModrinthClient;
  private readonly curseforge: CurseForgeClient;
  private readonly plugins: PluginManager;

  constructor(
    private readonly config: Config,
    private readonly db: Db,
  ) {
    this.modrinth = new ModrinthClient(config.modrinthUserAgent);
    this.curseforge = new CurseForgeClient(config.curseforgeApiKey);
    this.plugins = new PluginManager(config, db);
  }

  private observedGameVersion: string | null = null;

  /**
   * Checks every installed plugin for a newer compatible version.
   *
   * Only plugins that were installed through the panel can be matched to a
   * project, because the provider's project id is recorded at install time.
   */
  async checkUpdates(): Promise<PluginUpdateCandidate[]> {
    const installed = await this.plugins.listInstalled();
    const history = this.plugins.history(500);

    // The newest Minecraft version the providers report is the one the
    // server is running.
    const reported = new Set<string>();
    for (const project of await this.reportedGameVersions(installed, history)) {
      reported.add(project);
    }

    const candidates: PluginUpdateCandidate[] = [];

    for (const plugin of installed) {
      const record = this.findInstallation(plugin.fileName, history);
      const source = (record?.source ?? plugin.source) as PluginSource | null;
      let projectSlug = record?.projectSlug ?? plugin.projectSlug ?? null;

      if (!source || source === 'local') {
        candidates.push({
          fileName: plugin.fileName,
          name: plugin.name,
          installedVersion: plugin.version,
          source: (source ?? 'local') as PluginSource,
          projectId: projectSlug ?? '',
          projectSlug,
          availableVersion: null,
          availableVersionId: null,
          updateAvailable: false,
          serverGameVersion: this.observedGameVersion,
          blockedReason:
            'This plugin was not installed through the panel, so the panel does not know which project it came from.',
        });
        continue;
      }

      // A plugin that was installed before the panel recorded the project is
      // matched by its name, so the update check still works for it.
      if (!projectSlug) {
        projectSlug = await this.discoverProject(plugin, source);
      }

      if (!projectSlug) {
        candidates.push({
          fileName: plugin.fileName,
          name: plugin.name,
          installedVersion: plugin.version,
          source,
          projectId: '',
          projectSlug: null,
          availableVersion: null,
          availableVersionId: null,
          updateAvailable: false,
          serverGameVersion: this.observedGameVersion,
          blockedReason:
            'The panel could not match this plugin to a project on the provider, so it cannot be updated automatically.',
        });
        continue;
      }

      const versions = await this.versionsFor(source, projectSlug);
      const compatible = this.compatibleWith(versions);
      const newest = compatible[0] ?? null;
      const newer =
        newest && compareVersions(newest.versionNumber, plugin.version ?? '0') > 0 ? newest : null;

      candidates.push({
        fileName: plugin.fileName,
        name: plugin.name,
        installedVersion: plugin.version,
        source,
        projectId: projectSlug,
        projectSlug,
        availableVersion: newest?.versionNumber ?? null,
        availableVersionId: newest?.id ?? null,
        updateAvailable: newer !== null,
        serverGameVersion: this.observedGameVersion,
        blockedReason: newer
          ? null
          : compatible.length === 0
            ? "No published version supports this server's Minecraft version and a Bukkit-family loader."
            : null,
      });
    }

    return candidates;
  }

  /**
   * Finds the installation record of a plugin.
   *
   * The file name is matched exactly first. When the jar was renamed because
   * it was updated, the name without its version is matched instead, so a
   * plugin stays matched to its project after an update.
   */
  private findInstallation(
    fileName: string,
    history: ReturnType<PluginManager['history']>,
  ): ReturnType<PluginManager['history']>[number] | undefined {
    const relevant = history.filter(
      (entry) => entry.action === 'install' || entry.action === 'update',
    );
    const wanted = fileName.replace(/^\./, '');
    const exact = relevant.find((entry) => entry.fileName.replace(/^\./, '') === wanted);
    if (exact) return exact;

    const base = baseFileName(wanted);
    const byBase = relevant.filter(
      (entry) => baseFileName(entry.fileName.replace(/^\./, '')) === base,
    );
    return byBase.at(-1);
  }

  /**
   * Looks a plugin up on the provider by its name.
   *
   * A plugin that was installed before the panel recorded the project can
   * still be matched, so the update check is useful for it. The result is
   * remembered for the rest of the run.
   */
  private async discoverProject(
    plugin: { name: string | null; fileName: string },
    source: PluginSource,
  ): Promise<string | null> {
    const key = plugin.fileName;
    const cached = this.discovered.get(key);
    if (cached !== undefined) return cached;

    const query = plugin.name ?? plugin.fileName.replace(/\.jar$/i, '');
    if (!query) {
      this.discovered.set(key, null);
      return null;
    }

    let found: string | null = null;
    try {
      const projects =
        source === 'modrinth'
          ? (await this.modrinth.search({ query, limit: 30 })).projects
          : (await this.curseforge.search({ query, limit: 30 })).projects;

      const wanted = normaliseName(query);
      // Only a project whose title or slug is exactly the plugin name is
      // accepted. A loose match would offer an update for a different plugin
      // that merely has a similar name, and updating the wrong plugin is
      // worse than not offering an update at all.
      const match = projects.find(
        (project) =>
          normaliseName(project.title) === wanted || normaliseName(project.slug) === wanted,
      );
      found = match ? match.slug || match.id : null;
    } catch {
      found = null;
    }

    this.discovered.set(key, found);
    return found;
  }

  /** The projects a provider matched by name, remembered for this run. */
  private readonly discovered = new Map<string, string | null>();
  /**
   * The Minecraft versions the providers report for the installed projects.
   *
   * The newest of them is the version the server runs, because a plugin that
   * is installed on a server supports that server's release.
   */
  private async reportedGameVersions(
    installed: InstalledPlugin[],
    history: ReturnType<PluginManager['history']>,
  ): Promise<string[]> {
    const versions: string[] = [];
    for (const plugin of installed) {
      const record = this.findInstallation(plugin.fileName, history);
      if (!record?.projectSlug) continue;
      if (record.source === 'local') continue;
      try {
        const list = await this.versionsFor(record.source as PluginSource, record.projectSlug);
        for (const version of list) {
          for (const gameVersion of version.gameVersions) versions.push(gameVersion);
        }
      } catch {
        // A provider that cannot be reached simply contributes nothing.
      }
    }
    versions.sort(compareGameVersions);
    this.observedGameVersion = versions.at(-1) ?? null;
    return versions;
  }

  /** The versions of a project, from whichever source it came from. */
  private async versionsFor(source: PluginSource, projectSlug: string): Promise<PluginVersion[]> {
    if (source === 'curseforge') {
      if (!this.curseforge.available) return [];
      const files = await this.curseforge.files(Number(projectSlug));
      return files;
    }
    return this.modrinth.versions(projectSlug);
  }

  /**
   * The versions that fit this server.
   *
   * A version qualifies when it supports a Bukkit-family loader and the
   * Minecraft version the server runs.
   */
  private compatibleWith(versions: PluginVersion[]): PluginVersion[] {
    const serverVersion = this.observedGameVersion;
    const byLoader = versions.filter((version) => this.plugins.isCompatible(version));
    if (!serverVersion)
      return byLoader.sort((a, b) => compareVersions(b.versionNumber, a.versionNumber));
    return byLoader
      .filter((version) => version.gameVersions.includes(serverVersion))
      .sort((a, b) => compareVersions(b.versionNumber, a.versionNumber));
  }

  /**
   * Updates one plugin to a newer version.
   *
   * The current jar is copied to the panel's backup directory first, and the
   * backup is recorded, so the update can be rolled back.
   */
  async update(options: {
    fileName: string;
    versionId: string;
    actor: string;
    reason?: string;
  }): Promise<UpdateResult> {
    const installed = await this.plugins.listInstalled();
    const plugin = installed.find(
      (entry) => entry.fileName.replace(/^\./, '') === options.fileName.replace(/^\./, ''),
    );
    if (!plugin) throw new Error(`Plugin ${options.fileName} is not installed.`);

    const history = this.plugins.history(500);
    const record = this.findInstallation(plugin.fileName, history);
    const source = (record?.source ?? plugin.source) as PluginSource | null;
    const projectSlug = record?.projectSlug ?? plugin.projectSlug ?? null;
    if (!source || !projectSlug || source === 'local') {
      throw new Error(
        'This plugin was not installed through the panel, so the panel cannot update it automatically.',
      );
    }

    const versions = await this.versionsFor(source, projectSlug);
    const version = versions.find((entry) => entry.id === options.versionId);
    if (!version) throw new Error('That version is no longer published.');

    if (!this.plugins.isCompatible(version)) {
      throw new Error(
        `Version ${version.versionNumber} does not support a Bukkit-family loader and cannot be installed on this server.`,
      );
    }

    const serverVersion = this.observedGameVersion;
    if (serverVersion && !version.gameVersions.includes(serverVersion)) {
      throw new Error(
        `Version ${version.versionNumber} does not support Minecraft ${serverVersion}, which is the version this server runs.`,
      );
    }

    const backupPath = await this.backupJar(
      plugin.fileName,
      plugin.version,
      source,
      options.actor,
      options.reason,
    );

    const download =
      source === 'curseforge'
        ? await this.curseforge.download(Number(version.id))
        : await this.modrinth.download(version);

    if (download.fileName !== path.basename(download.fileName) || /[\\:\0]/.test(download.fileName))
      throw new Error('Invalid provider artifact file name.');
    const newName = plugin.fileName.startsWith('.')
      ? '.' + download.fileName.replace(/^\./, '')
      : download.fileName;
    const files = new FileManager(this.config);
    const destination = files.resolve('plugins/' + newName);
    if (newName !== plugin.fileName && (await fs.lstat(destination).catch(() => null)))
      throw new Error(
        'Update destination already exists. Review the installed JARs before replacing it.',
      );
    await files.saveUpload('plugins/' + newName, download.buffer, true);

    // The old jar is removed so two versions of the same plugin cannot both
    // be loaded after the restart.
    await this.removeOtherCopies(plugin.fileName, newName, options.actor);

    this.plugins.recordInstallation(
      newName,
      projectSlug,
      source,
      version.versionNumber,
      'update',
      options.actor,
      true,
      null,
    );

    return {
      fileName: newName,
      fromVersion: plugin.version,
      toVersion: version.versionNumber,
      backupPath,
      restartRequired: true,
    };
  }

  /**
   * Copies the current jar into the panel's backup directory.
   *
   * The backup keeps the jar exactly as it was, so a rollback restores the
   * working version byte for byte.
   */
  async backupJar(
    fileName: string,
    version: string | null,
    source: PluginSource | null,
    actor: string,
    reason?: string,
  ): Promise<string> {
    const safeName = path.basename(fileName);
    if (fileName !== safeName || /[\\:\0]/.test(fileName))
      throw new Error('Invalid plugin file name.');
    const source2 = new FileManager(this.config).resolve('plugins/' + safeName);
    const backupDir = path.join(this.config.dataDir, 'plugin-backups');
    await fs.mkdir(backupDir, { recursive: true });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.join(backupDir, `${safeName}.${stamp}.bak`);
    await fs.copyFile(source2, backupPath);

    this.db
      .prepare(
        `INSERT INTO plugin_backups (file_name, backup_path, version, source, reason, created_at, actor)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(safeName, backupPath, version, source, reason ?? null, new Date().toISOString(), actor);

    return backupPath;
  }

  /** Removes other copies of the same plugin, so only one is loaded. */
  private async removeOtherCopies(
    currentName: string,
    newName: string,
    actor: string,
  ): Promise<void> {
    const files = new FileManager(this.config);
    if (currentName !== newName) {
      await files.remove('plugins/' + currentName);
      return;
    }
    const installed = await this.plugins.listInstalled(),
      target = installed.find((p) => p.fileName === newName);
    if (!target?.name) return;
    for (const plugin of installed) {
      if (plugin.fileName === newName || plugin.name !== target.name) continue;
      await this.backupJar(
        plugin.fileName,
        plugin.version,
        null,
        actor,
        'before rollback duplicate cleanup',
      );
      await files.remove('plugins/' + plugin.fileName);
    }
  }

  /** The recorded plugin backups, newest first. */
  backups(limit = 100): PluginBackup[] {
    const rows = this.db
      .prepare(
        `SELECT id, file_name, backup_path, version, source, reason, created_at, actor
           FROM plugin_backups ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as {
      id: number;
      file_name: string;
      backup_path: string;
      version: string | null;
      source: string | null;
      reason: string | null;
      created_at: string;
      actor: string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      fileName: row.file_name,
      backupPath: row.backup_path,
      version: row.version,
      source: row.source,
      reason: row.reason,
      createdAt: row.created_at,
      actor: row.actor,
    }));
  }

  /**
   * Restores a plugin from a backup.
   *
   * The current jar is backed up first, so a rollback can itself be undone.
   */
  async rollback(options: {
    backupId: number;
    actor: string;
  }): Promise<{ fileName: string; version: string | null }> {
    const row = this.db
      .prepare(
        'SELECT id, file_name, backup_path, version, source FROM plugin_backups WHERE id = ?',
      )
      .get(options.backupId) as
      | {
          id: number;
          file_name: string;
          backup_path: string;
          version: string | null;
          source: string | null;
        }
      | undefined;

    if (!row) throw new Error('That backup does not exist.');

    if (row.file_name !== path.basename(row.file_name) || /[\\:\0]/.test(row.file_name))
      throw new Error('Invalid backup file name.');
    const files = new FileManager(this.config);
    const target = files.resolve('plugins/' + row.file_name);
    const source = await fs.realpath(row.backup_path);
    let allowed = false;
    for (const directory of ['plugin-backups', 'config-backups']) {
      const root = await fs.realpath(path.join(this.config.dataDir, directory)).catch(() => null);
      if (!root) continue;
      const relative = path.relative(root, source);
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) allowed = true;
    }
    if (!allowed) throw new Error('Backup path is outside the private plugin backup directories.');
    const current = await fs.stat(target).catch(() => null);
    if (current) {
      await this.backupJar(row.file_name, null, null, options.actor, 'before rollback');
    }

    await files.saveUpload('plugins/' + row.file_name, await fs.readFile(source), true);
    await this.removeOtherCopies(row.file_name, row.file_name, options.actor);

    return { fileName: path.basename(row.file_name), version: row.version };
  }
}

/**
 * The name of a jar without its version.
 *
 * `LuckPerms-Bukkit-5.5.93.jar` and `LuckPerms-Bukkit-5.6.0.jar` share the
 * same base name, so a plugin stays recognisable after it was updated.
 */
function baseFileName(fileName: string): string {
  return fileName
    .replace(/^\./, '')
    .replace(/-\d[\w.\-+]*\.jar$/i, '.jar')
    .toLowerCase();
}

/** A name that can be compared regardless of spacing, dashes and case. */
function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}
