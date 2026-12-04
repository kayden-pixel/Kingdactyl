import { useState } from 'react';
import { backups as backupsApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { Backup } from '../lib/types';
import { formatBytes, formatDateTime, formatRelative } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Modal,
  Skeleton,
} from '../components/ui';
import { IconBackup, IconDownload, IconRefresh, IconTrash } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

export function BackupsPage() {
  const toast = useToast();
  const { can } = useAuth();

  const [creating, setCreating] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<Backup | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Backup | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useAsync(() => backupsApi.list(), []);
  const list = query.data;
  const backups = list?.backups ?? [];

  async function createBackup() {
    setCreating(true);
    try {
      const backup = await backupsApi.create();
      toast.success(`Backup ${backup.fileName} created.`);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The backup could not be created.');
    } finally {
      setCreating(false);
    }
  }

  async function restoreBackup(backup: Backup) {
    setBusy(true);
    try {
      await backupsApi.restore(backup.id);
      toast.success(`Restored ${backup.fileName}.`);
      setRestoreTarget(null);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The backup could not be restored.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteBackup(backup: Backup) {
    setBusy(true);
    try {
      await backupsApi.remove(backup.id);
      toast.success(`Deleted ${backup.fileName}.`);
      setDeleteTarget(null);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The backup could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Backups</h1>
          <p className="page-description">
            Archive, download and restore server snapshots.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="primary"
            onClick={() => void createBackup()}
            loading={creating}
            disabled={!can('backups:create')}
          >
            <IconBackup size={14} />
            Create backup
          </Button>
          <Button variant="ghost" onClick={query.reload}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {query.error && <ErrorState error={query.error} onRetry={query.reload} />}

      <div className="grid grid-3">
        <div className="stat">
          <span className="stat-label">Stored backups</span>
          {query.initialLoading ? (
            <Skeleton width="40%" height={24} />
          ) : (
            <span className="stat-value">{backups.length}</span>
          )}
          <span className="stat-meta">Archives currently on disk</span>
        </div>
        <div className="stat">
          <span className="stat-label">Storage used</span>
          {query.initialLoading ? (
            <Skeleton width="60%" height={24} />
          ) : (
            <span className="stat-value">{formatBytes(list?.totalSize ?? 0)}</span>
          )}
          <span className="stat-meta">Total size of all stored archives</span>
        </div>
        <div className="stat">
          <span className="stat-label">Retention</span>
          {query.initialLoading ? (
            <Skeleton width="50%" height={24} />
          ) : (
            <span className="stat-value">{list?.retentionDays ?? '—'} days</span>
          )}
          <span className="stat-meta">Backups older than this are pruned</span>
        </div>
      </div>

      <Card title="Backup archives" flush>
        {query.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={160} />
          </div>
        ) : backups.length === 0 ? (
          <EmptyState
            title="No backups yet"
            description="Create your first backup to protect the server files."
            icon={<IconBackup size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Archive</th>
                  <th scope="col">Origin</th>
                  <th scope="col" className="text-right">
                    Size
                  </th>
                  <th scope="col" className="text-right">
                    Duration
                  </th>
                  <th scope="col" className="text-right">
                    Created
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {backups.map((backup) => (
                  <tr key={backup.id}>
                    <td>
                      <div className="stack" style={{ minWidth: 0 }}>
                        <span className="truncate">{backup.fileName}</span>
                        <span className="text-xs text-muted row gap-2">
                          {backup.includesWorlds ? 'Includes world data' : 'World data excluded'}
                          {backup.checksum && (
                            <span className="mono" title={backup.checksum}>
                              sha256 {backup.checksum.slice(0, 8)}…
                            </span>
                          )}
                        </span>
                      </div>
                    </td>
                    <td>
                      <Badge tone={backup.origin === 'manual' ? 'accent' : 'neutral'}>{backup.origin}</Badge>
                    </td>
                    <td className="text-right mono text-xs">{formatBytes(backup.size)}</td>
                    <td className="text-right mono text-xs">
                      {backup.durationSeconds !== null ? `${backup.durationSeconds}s` : '—'}
                    </td>
                    <td className="text-right text-xs text-muted" title={formatDateTime(backup.createdAt)}>
                      {formatRelative(backup.createdAt)}
                    </td>
                    <td>
                      <div className="table-actions">
                        <a
                          className="btn btn-ghost btn-sm btn-icon"
                          href={backupsApi.downloadUrl(backup.id)}
                          aria-label={`Download ${backup.fileName}`}
                          title="Download"
                        >
                          <IconDownload size={14} />
                        </a>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('backups:restore')}
                          onClick={() => setRestoreTarget(backup)}
                        >
                          Restore
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label={`Delete ${backup.fileName}`}
                          title="Delete"
                          disabled={!can('backups:create')}
                          onClick={() => setDeleteTarget(backup)}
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

      {restoreTarget && (
        <Modal
          title="Restore backup"
          description={`Restore ${restoreTarget.fileName} over the current server files?`}
          onClose={() => setRestoreTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRestoreTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void restoreBackup(restoreTarget)}>
                Restore
              </Button>
            </>
          }
        >
          <div className="inline-warning">
            <strong>Current files will be overwritten.</strong> The server must be stopped before a
            restore can run.
          </div>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">Archive</span>
              <span className="kv-value mono text-xs">{restoreTarget.fileName}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Created</span>
              <span className="kv-value text-xs">{formatDateTime(restoreTarget.createdAt)}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">World data</span>
              <span className="kv-value text-xs">
                {restoreTarget.includesWorlds ? 'Included' : 'Not included'}
              </span>
            </div>
          </div>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="Delete backup"
          description={`Permanently delete ${deleteTarget.fileName}?`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void deleteBackup(deleteTarget)}>
                <IconTrash size={14} />
                Delete
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            The archive is removed from storage. This cannot be undone.
          </p>
        </Modal>
      )}
    </div>
  );
}
