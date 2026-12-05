import { droppedFiles } from '../lib/uploads';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { plugins as pluginsApi } from '../lib/api';
import { useAsync, useDebounced } from '../hooks/useAsync';
import type {
  InstalledPlugin,
  PluginBackupEntry,
  PluginProject,
  PluginSource,
  PluginUpdateCandidate,
  PluginVersion,
} from '../lib/types';
import { formatBytes, formatDateTime, formatNumber, stringList } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  InlineError,
  InlineSuccess,
  Modal,
  Skeleton,
} from '../components/ui';
import {
  IconDownload,
  IconPuzzle,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUpload,
  IconWarning,
} from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

const PAGE_SIZE = 24;

/** Bukkit-family loaders the panel can filter by. */
const LOADER_OPTIONS = ['bukkit', 'spigot', 'paper', 'purpur', 'folia'] as const;

function sourceTone(source: PluginSource): 'accent' | 'purple' | 'neutral' {
  if (source === 'modrinth') return 'accent';
  if (source === 'curseforge') return 'purple';
  return 'neutral';
}

export function PluginManagerPage() {
  const toast = useToast();
  const { can } = useAuth();

  const [query, setQuery] = useState('');
  const [source, setSource] = useState<'' | PluginSource>('');
  const [gameVersion, setGameVersion] = useState('');
  const [loader, setLoader] = useState('');
  const [page, setPage] = useState(1);
  const [installTarget, setInstallTarget] = useState<PluginProject | null>(null);
  const [versions, setVersions] = useState<PluginVersion[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState('');
  const [installBusy, setInstallBusy] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<InstalledPlugin | null>(null);
  const [busy, setBusy] = useState(false);

  const [updates, setUpdates] = useState<PluginUpdateCandidate[] | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [backups, setBackups] = useState<PluginBackupEntry[]>([]);

  /** Checks every installed plugin for a newer compatible version. */
  const checkUpdates = useCallback(async () => {
    setUpdateBusy(true);
    setUpdateError(null);
    try {
      const result = await pluginsApi.updates();
      setUpdates(result.updates);
    } catch (cause) {
      setUpdateError(cause instanceof Error ? cause.message : 'The update check failed.');
    } finally {
      setUpdateBusy(false);
    }
  }, []);

  const loadBackups = useCallback(async () => {
    try {
      const result = await pluginsApi.backups();
      setBackups(result.backups);
    } catch {
      // The backup list is a convenience; a failure must not break the page.
    }
  }, []);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  async function applyUpdate(candidate: PluginUpdateCandidate) {
    if (!candidate.availableVersionId) return;
    setUpdateBusy(true);
    setUpdateError(null);
    try {
      await pluginsApi.applyUpdate(candidate.fileName, candidate.availableVersionId);
      toast.success(
        `Updated ${candidate.fileName} to ${candidate.availableVersion}. The server must restart to load it.`,
      );
      await checkUpdates();
      await loadBackups();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The update failed.';
      setUpdateError(message);
      toast.error(message);
    } finally {
      setUpdateBusy(false);
    }
  }

  async function rollback(backupId: number) {
    setUpdateBusy(true);
    setUpdateError(null);
    try {
      const result = await pluginsApi.rollback(backupId);
      toast.success(
        `Restored ${result.fileName}. The server must restart to load it.`,
      );
      await loadBackups();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The rollback failed.';
      setUpdateError(message);
      toast.error(message);
    } finally {
      setUpdateBusy(false);
    }
  }
  const uploadRef = useRef<HTMLInputElement | null>(null);

  const debouncedQuery = useDebounced(query, 350);

  const searchQuery = useAsync(
    () =>
      pluginsApi.search({
        query: debouncedQuery,
        source: source === '' ? undefined : source,
        gameVersion: gameVersion || undefined,
        loader: loader || undefined,
        page,
        limit: PAGE_SIZE,
      }),
    [debouncedQuery, source, gameVersion, loader, page],
  );

  const installedQuery = useAsync(() => pluginsApi.installed(), []);
  const historyQuery = useAsync(() => pluginsApi.history(), []);
  const versionsQuery = useAsync(() => pluginsApi.gameVersions(), []);
  const minecraftVersions = versionsQuery.data?.versions ?? [];

  useEffect(() => {
    setPage(1);
  }, [debouncedQuery, source, gameVersion, loader]);

  const installed = installedQuery.data?.plugins ?? [];

  const installedBySlug = useMemo(() => {
    const map = new Map<string, InstalledPlugin>();
    for (const plugin of installed) {
      if (plugin.projectSlug) map.set(plugin.projectSlug.toLowerCase(), plugin);
    }
    return map;
  }, [installed]);

  const openInstall = useCallback(async (project: PluginProject) => {
    setInstallTarget(project);
    setInstallError(null);
    setSelectedVersion('');
    setVersions(null);
    setVersionsLoading(true);
    try {
      const response = await pluginsApi.versions(project.source, project.id);
      setVersions(response.versions);
      const best = response.versions.find((version) => version.versionNumber === project.latestCompatibleVersion);
      setSelectedVersion((best ?? response.versions[0])?.id ?? '');
    } catch (cause) {
      setInstallError(cause instanceof Error ? cause.message : 'Versions could not be loaded.');
    } finally {
      setVersionsLoading(false);
    }
  }, []);

  async function runInstall() {
    if (!installTarget) return;
    if (!selectedVersion) {
      setInstallError('Select a version to install.');
      return;
    }
    setInstallBusy(true);
    setInstallError(null);
    try {
      const response = await pluginsApi.install(
        installTarget.source,
        installTarget.id,
        selectedVersion,
        installTarget.slug || undefined,
      );
      toast.success(
        `Installed ${response.installed.join(', ') || installTarget.title}.${
          response.restartRequired ? ' A server restart is required.' : ''
        }`,
      );
      setInstallTarget(null);
      installedQuery.reload();
      historyQuery.reload();
      searchQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The plugin could not be installed.';
      setInstallError(message);
      toast.error(message);
    } finally {
      setInstallBusy(false);
    }
  }

  async function togglePlugin(plugin: InstalledPlugin) {
    setBusy(true);
    try {
      if (plugin.enabled) {
        await pluginsApi.disable(plugin.fileName);
        toast.success(`Disabled ${plugin.fileName}.`);
      } else {
        await pluginsApi.enable(plugin.fileName);
        toast.success(`Enabled ${plugin.fileName}.`);
      }
      installedQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The plugin could not be updated.');
    } finally {
      setBusy(false);
    }
  }

  async function removePlugin(plugin: InstalledPlugin) {
    setBusy(true);
    try {
      await pluginsApi.remove(plugin.fileName);
      toast.success(`Removed ${plugin.fileName}.`);
      setRemoveTarget(null);
      installedQuery.reload();
      historyQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The plugin could not be removed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload(fileList: FileList | File[] | null) {
    if (!fileList || fileList.length === 0) return;
    if (Array.from(fileList).some(file => !file.name.toLowerCase().endsWith('.jar'))) { toast.error('Only plugin JAR files are accepted.'); return; }
    setBusy(true);
    try {
      for (const file of Array.from(fileList)) {
        const existing = installedQuery.data?.plugins?.some(plugin => plugin.fileName === file.name);
        if (existing && !window.confirm(`Replace ${file.name}? The current JAR will be backed up for rollback.`)) continue;
        await pluginsApi.upload(file,Boolean(existing));
      }
      toast.success(`Uploaded ${fileList.length} JAR(s).`);
      installedQuery.reload();
      historyQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The upload failed.');
    } finally {
      setBusy(false);
      if (uploadRef.current) uploadRef.current.value = '';
    }
  }

  const projects = searchQuery.data?.projects ?? [];
  const total = searchQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // Providers may omit the dependency list entirely.
  const installDependencies = Array.isArray(installTarget?.dependencies)
    ? installTarget.dependencies
    : [];
  const installations = historyQuery.data?.installations ?? [];

  return (
    <div className="page" onDragOver={event => { if (can('plugins:install')) event.preventDefault(); }} onDrop={event => { event.preventDefault(); if (can('plugins:install') && !busy) void droppedFiles(event.dataTransfer).then(items => handleUpload(items.map(item => item.file))).catch(error => toast.error(String(error))); }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Plugin Manager</h1>
          <p className="page-description">
            Browse Modrinth and CurseForge, then install plugins that match this server.
          </p>
        </div>
        <div className="page-actions">
          <input
            ref={uploadRef}
            type="file"
            accept=".jar"
            multiple
            className="sr-only"
            aria-label="Upload plugin JAR"
            onChange={(event) => void handleUpload(event.target.files)}
          />
          <Button onClick={() => uploadRef.current?.click()} disabled={!can('plugins:install')} loading={busy}>
            <IconUpload size={14} />
            Upload JAR
          </Button>
          <Button variant="ghost" onClick={() => { searchQuery.reload(); installedQuery.reload(); }}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      <Card>
        <div className="grid grid-4" style={{ gap: 'var(--sp-3)' }}>
          <Field label="Search" htmlFor="plugin-query">
            <div className="search-input">
              <IconSearch size={14} className="search-icon" />
              <input
                id="plugin-query"
                className="input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Plugin name or keyword"
              />
            </div>
          </Field>
          <Field label="Source" htmlFor="plugin-source">
            <select
              id="plugin-source"
              className="select"
              value={source}
              onChange={(event) => setSource(event.target.value as '' | PluginSource)}
            >
              <option value="">All sources</option>
              <option value="modrinth">Modrinth</option>
              <option value="curseforge">CurseForge</option>
            </select>
          </Field>
          <Field label="Minecraft version" htmlFor="plugin-version">
            <select
              id="plugin-version"
              className="select"
              value={gameVersion}
              onChange={(event) => setGameVersion(event.target.value)}
            >
              <option value="">All versions</option>
              {minecraftVersions.map((version) => (
                <option key={version} value={version}>
                  {version}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Loader" htmlFor="plugin-loader">
            <select
              id="plugin-loader"
              className="select"
              value={loader}
              onChange={(event) => setLoader(event.target.value)}
            >
              <option value="">All loaders</option>
              {LOADER_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Card>

      <Card
        title="Installed plugins"
        subtitle={`${installed.length} plugin${installed.length === 1 ? '' : 's'} on the server`}
        flush
      >
        {installedQuery.error ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={installedQuery.error} onRetry={installedQuery.reload} />
          </div>
        ) : installedQuery.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={60} />
          </div>
        ) : installed.length === 0 ? (
          <EmptyState
            title="No plugins installed"
            description="Search the marketplaces above to add your first plugin."
            icon={<IconPuzzle size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Plugin</th>
                  <th scope="col">Version</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="text-right">
                    Size
                  </th>
                  <th scope="col" className="text-right">
                    Modified
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {installed.map((plugin) => (
                  <tr key={plugin.fileName}>
                    <td>
                      <div className="file-name-cell">
                        <span className="file-icon">
                          <IconPuzzle size={14} />
                        </span>
                        <div className="stack" style={{ minWidth: 0 }}>
                          <span className="truncate">{plugin.name ?? plugin.fileName}</span>
                          <span className="text-xs text-muted truncate">{plugin.fileName}</span>
                        </div>
                      </div>
                    </td>
                    <td className="mono text-xs">{plugin.version ?? 'Unknown'}</td>
                    <td>
                      <div className="row gap-2">
                        <Badge tone={plugin.enabled ? 'success' : 'neutral'}>
                          {plugin.running ? 'Running' : plugin.enabled ? 'Enabled on disk' : 'Disabled on disk'}
                        </Badge>
                        {plugin.restartRequired && <Badge tone="warning">Restart required</Badge>}
                        {plugin.source && <Badge tone={sourceTone(plugin.source)}>{plugin.source}</Badge>}
                      </div>
                    </td>
                    <td className="text-right mono text-xs">{formatBytes(plugin.size)}</td>
                    <td className="text-right text-xs text-muted">{formatDateTime(plugin.modifiedAt)}</td>
                    <td>
                      <div className="table-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('plugins:install') || busy}
                          onClick={() => void togglePlugin(plugin)}
                        >
                          {plugin.enabled ? 'Disable' : 'Enable'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label={`Remove ${plugin.fileName}`}
                          title="Remove"
                          disabled={!can('plugins:remove') || busy}
                          onClick={() => setRemoveTarget(plugin)}
                        >
                          <IconTrash size={14} />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card
        title="Updates"
        subtitle="Checks Modrinth and CurseForge for a newer version that supports this server's Minecraft version and a Bukkit-family loader. The old jar is backed up before an update, so it can always be rolled back."
      >
        {updateError && <InlineError>{updateError}</InlineError>}
        <div className="row gap-2">
          <Button
            variant="primary"
            loading={updateBusy}
            disabled={!can('plugins:view')}
            onClick={() => void checkUpdates()}
          >
            <IconRefresh size={14} />
            Check for updates
          </Button>
        </div>

        {updates !== null && (
          <div className="table-wrap" style={{ marginTop: 'var(--sp-4)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Plugin</th>
                  <th scope="col">Installed</th>
                  <th scope="col">Available</th>
                  <th scope="col">Source</th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {updates.map((candidate) => (
                  <tr key={candidate.fileName}>
                    <td>
                      <div className="stack" style={{ minWidth: 0 }}>
                        <span className="truncate">{candidate.name ?? candidate.fileName}</span>
                        <span className="text-xs text-muted truncate">{candidate.fileName}</span>
                      </div>
                    </td>
                    <td className="mono text-xs">{candidate.installedVersion ?? 'Unknown'}</td>
                    <td className="mono text-xs">
                      {candidate.availableVersion ?? '—'}
                      {candidate.updateAvailable && (
                        <Badge tone="success">update</Badge>
                      )}
                    </td>
                    <td>
                      <Badge tone="neutral">{candidate.source}</Badge>
                    </td>
                    <td className="text-right">
                      {candidate.blockedReason ? (
                        <span className="text-xs text-muted" title={candidate.blockedReason}>
                          {candidate.blockedReason}
                        </span>
                      ) : candidate.updateAvailable ? (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!can('plugins:install') || updateBusy}
                          onClick={() => void applyUpdate(candidate)}
                        >
                          Update
                        </Button>
                      ) : (
                        <span className="text-xs text-muted">Up to date</span>
                      )}
                    </td>
                  </tr>
                ))}
                {updates.length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-sm text-muted">
                      No installed plugins were found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {backups.length > 0 && (
          <div className="table-wrap" style={{ marginTop: 'var(--sp-4)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Backed up jar</th>
                  <th scope="col">Version</th>
                  <th scope="col">Reason</th>
                  <th scope="col">When</th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {backups.map((backup) => (
                  <tr key={backup.id}>
                    <td className="mono text-xs">{backup.fileName}</td>
                    <td className="mono text-xs">{backup.version ?? 'Unknown'}</td>
                    <td className="text-xs text-muted">{backup.reason ?? '—'}</td>
                    <td className="text-xs text-muted">{formatDateTime(backup.createdAt)}</td>
                    <td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!can('plugins:install') || updateBusy}
                        onClick={() => void rollback(backup.id)}
                      >
                        Roll back
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="page-header">
        <div>
          <h2 className="page-title" style={{ fontSize: 'var(--text-lg)' }}>
            Marketplace
          </h2>
          <p className="page-description">
            {searchQuery.initialLoading
              ? 'Searching…'
              : `${formatNumber(total)} project${total === 1 ? '' : 's'} found`}
          </p>
        </div>
      </div>

      {searchQuery.error ? (
        <Card>
          <ErrorState error={searchQuery.error} onRetry={searchQuery.reload} />
        </Card>
      ) : searchQuery.initialLoading ? (
        <div className="plugin-grid">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="plugin-card" key={index}>
              <Skeleton width={44} height={44} radius={8} />
              <div className="plugin-body">
                <Skeleton width="60%" height={16} />
                <Skeleton height={12} />
                <Skeleton width="40%" height={12} />
              </div>
            </div>
          ))}
        </div>
      ) : projects.length === 0 ? (
        <Card>
          <EmptyState
            title="No projects matched"
            description="Try a different search term, source or version filter."
            icon={<IconSearch size={20} />}
          />
        </Card>
      ) : (
        <div className="plugin-grid">
          {projects.map((project) => {
            const local = project.slug ? installedBySlug.get(project.slug.toLowerCase()) : undefined;
            const updateAvailable =
              project.updateAvailable ||
              (local !== undefined && project.latestCompatibleVersion !== null);
            const gameVersions = stringList(project.gameVersions);
            const title = project.title || 'Unknown project';
            return (
              <article className="plugin-card" key={`${project.source}-${project.id}`}>
                {project.iconUrl ? (
                  <img className="plugin-icon" src={project.iconUrl} alt="" loading="lazy" />
                ) : (
                  <span className="plugin-icon" aria-hidden="true">
                    {title.slice(0, 2).toUpperCase()}
                  </span>
                )}
                <div className="plugin-body">
                  <div className="plugin-title-row">
                    <h3 className="plugin-title truncate">{title}</h3>
                    <Badge tone={sourceTone(project.source)}>{project.source}</Badge>
                  </div>
                  <p className="plugin-desc">{project.description || 'No description provided.'}</p>
                  <div className="plugin-meta">
                    <span>by {project.author || 'Unknown'}</span>
                    <span className="row gap-1">
                      <IconDownload size={11} />
                      {formatNumber(project.downloads)}
                    </span>
                    {project.installed && <span className="text-success">Installed</span>}
                    {updateAvailable && project.installed && (
                      <span className="text-warning row gap-1">
                        <IconWarning size={11} />
                        Update available
                      </span>
                    )}
                  </div>
                  {gameVersions.length > 0 && (
                    <div className="plugin-meta">
                      <span className="truncate">{gameVersions.slice(0, 6).join(' · ')}</span>
                    </div>
                  )}
                  <div className="plugin-actions">
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={!can('plugins:install')}
                      onClick={() => void openInstall(project)}
                    >
                      {project.installed ? 'Update' : 'Install'}
                    </Button>
                    {project.latestCompatibleVersion && (
                      <span className="text-xs text-muted row items-center">
                        latest {project.latestCompatibleVersion}
                      </span>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 && (
        <div className="pagination">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="row gap-2">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>
              Previous
            </Button>
            <Button size="sm" disabled={page >= totalPages} onClick={() => setPage((value) => value + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}

      <Card title="Installation history" subtitle="Recent plugin actions taken through the panel" flush>
        {historyQuery.error ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={historyQuery.error} onRetry={historyQuery.reload} />
          </div>
        ) : historyQuery.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={60} />
          </div>
        ) : installations.length === 0 ? (
          <EmptyState title="No installations recorded yet" description="Installed plugins will be listed here." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">File</th>
                  <th scope="col">Action</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="text-right">
                    When
                  </th>
                </tr>
              </thead>
              <tbody>
                {installations.map((entry) => (
                  <tr key={entry.id}>
                    <td className="mono text-xs truncate">{entry.fileName}</td>
                    <td>
                      <Badge
                        tone={
                          entry.action === 'install' || entry.action === 'update' ? 'accent' : 'neutral'
                        }
                      >
                        {entry.action}
                      </Badge>
                    </td>
                    <td className="text-xs">{entry.actor}</td>
                    <td>
                      <Badge tone={entry.success ? 'success' : 'danger'}>
                        {entry.success ? 'Success' : 'Failed'}
                      </Badge>
                      {entry.message && <span className="text-xs text-muted"> {entry.message}</span>}
                    </td>
                    <td className="text-right text-xs text-muted">{formatDateTime(entry.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {installTarget && (
        <Modal
          title={`Install ${installTarget.title}`}
          description="Confirm the version to install. Dependencies are resolved automatically."
          onClose={() => setInstallTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setInstallTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={installBusy}
                disabled={!can('plugins:install') || versionsLoading || !selectedVersion}
                onClick={() => void runInstall()}
              >
                Install
              </Button>
            </>
          }
        >
          {installError && <InlineError>{installError}</InlineError>}
          {versionsLoading ? (
            <Skeleton height={120} />
          ) : versions && versions.length > 0 ? (
            <Field label="Version" htmlFor="plugin-version-select" required>
              <select
                id="plugin-version-select"
                className="select"
                value={selectedVersion}
                onChange={(event) => setSelectedVersion(event.target.value)}
              >
                {versions.map((version) => {
                  const versionGameVersions = stringList(version.gameVersions);
                  return (
                    <option key={version.id} value={version.id}>
                      {version.versionNumber} · {formatBytes(version.size)}
                      {versionGameVersions.length > 0 ? ` · ${versionGameVersions[0]}` : ''}
                    </option>
                  );
                })}
              </select>
            </Field>
          ) : (
            <InlineError>No compatible versions are available for this project.</InlineError>
          )}
          {installDependencies.length > 0 && (
            <div className="stack gap-2">
              <p className="section-title">Dependencies</p>
              {installDependencies.map((dependency) => (
                <div className="row between gap-2" key={dependency.id}>
                  <span className="mono text-xs truncate">{dependency.id}</span>
                  <Badge tone={dependency.type === 'required' ? 'danger' : 'neutral'}>{dependency.type}</Badge>
                </div>
              ))}
            </div>
          )}
          {installTarget.installed && (
            <InlineSuccess>
              This project is already installed. Installing a version again will update it.
            </InlineSuccess>
          )}
        </Modal>
      )}

      {removeTarget && (
        <Modal
          title="Remove plugin"
          description={`Remove ${removeTarget.fileName} from the server?`}
          onClose={() => setRemoveTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoveTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void removePlugin(removeTarget)}>
                <IconTrash size={14} />
                Remove
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            The JAR file is deleted from the plugins folder. A restart is required for the change to
            take effect.
          </p>
        </Modal>
      )}
    </div>
  );
}
