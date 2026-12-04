import { AIConfiguration } from '../components/AIConfiguration';
import { DiscordConfiguration } from '../components/DiscordConfiguration';
import { useEffect, useMemo, useRef, useState } from 'react';
import { auth as authApi, brand as brandApi, database as databaseApi, settings as settingsApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { AuthSession, PanelSettings } from '../lib/types';
import { formatBytes, formatDateTime, formatRelative } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  InlineError,
  InlineSuccess,
  Skeleton,
} from '../components/ui';
import { IconDownload, IconRefresh, IconSettings, IconTrash, IconUpload } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

function normaliseSessions(payload: AuthSession[] | { sessions: AuthSession[] }): AuthSession[] {
  return Array.isArray(payload) ? payload : (payload.sessions ?? []);
}

type EditableValue = string | number | boolean;

/**
 * The panel settings payload has no published schema, so only scalar values
 * are rendered as editable fields. Nested objects and arrays are shown
 * read-only so nothing is silently dropped on save.
 */
function scalarEntries(settings: PanelSettings): [string, EditableValue][] {
  return Object.entries(settings).filter(
    (entry): entry is [string, EditableValue] =>
      typeof entry[1] === 'string' || typeof entry[1] === 'number' || typeof entry[1] === 'boolean',
  );
}

function complexEntries(settings: PanelSettings): [string, unknown][] {
  return Object.entries(settings).filter(
    (entry) => typeof entry[1] === 'object' && entry[1] !== null,
  );
}

export function SettingsPage() {
  const toast = useToast();
  const { user, can, logout } = useAuth();

  const settingsQuery = useAsync(() => settingsApi.get(), []);
  const sessionsQuery = useAsync(async () => normaliseSessions(await authApi.sessions()), []);

  const [draft, setDraft] = useState<Record<string, EditableValue>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | number | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const brandQuery = useAsync(async () => brandApi.info(), []);
  const databaseQuery = useAsync(async () => databaseApi.status(), []);

  const [databaseBusy, setDatabaseBusy] = useState(false);
  const [databaseMessage, setDatabaseMessage] = useState<string | null>(null);
  const [databaseError, setDatabaseError] = useState<string | null>(null);
  const importInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (brandQuery.data) setLogo(brandQuery.data.logo);
  }, [brandQuery.data]);

  async function uploadLogo() {
    if (!logoFile) return;
    setBusy(true);
    try {
      const result = await brandApi.uploadLogo(logoFile);
      setLogo(result.logo);
      setLogoFile(null);
      toast.success('The panel logo was uploaded.');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The logo could not be uploaded.');
    } finally {
      setBusy(false);
    }
  }

  async function removeLogo() {
    setBusy(true);
    try {
      await brandApi.removeLogo();
      setLogo(null);
      toast.success('The panel logo was removed.');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The logo could not be removed.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!settingsQuery.data) return;
    const next: Record<string, EditableValue> = {};
    for (const [key, value] of scalarEntries(settingsQuery.data)) next[key] = value;
    setDraft(next);
    setSaved(false);
  }, [settingsQuery.data]);

  const scalars = useMemo(
    () => (settingsQuery.data ? scalarEntries(settingsQuery.data) : []),
    [settingsQuery.data],
  );
  const complex = useMemo(
    () => (settingsQuery.data ? complexEntries(settingsQuery.data) : []),
    [settingsQuery.data],
  );

  const dirty = useMemo(() => {
    if (!settingsQuery.data) return false;
    return scalars.some(([key, value]) => draft[key] !== value);
  }, [scalars, draft, settingsQuery.data]);

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      const payload: PanelSettings = {};
      for (const [key, value] of Object.entries(draft)) payload[key] = value;
      await settingsApi.update(payload);
      toast.success('Panel settings saved.');
      setSaved(true);
      settingsQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The settings could not be saved.';
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  /** Downloads the current records as a portable JSON snapshot. */
  async function exportDatabase() {
    setDatabaseBusy(true);
    setDatabaseError(null);
    try {
      const response = await fetch(databaseApi.exportUrl(), { credentials: 'include' });
      if (!response.ok) throw new Error('The database could not be exported.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `kingdactyl-database-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      toast.success('The database was exported.');
      databaseQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The database could not be exported.';
      setDatabaseError(message);
      toast.error(message);
    } finally {
      setDatabaseBusy(false);
    }
  }

  /** Restores a snapshot that was exported earlier. */
  async function importDatabase(file: File) {
    setDatabaseBusy(true);
    setDatabaseError(null);
    setDatabaseMessage(null);
    try {
      const text = await file.text();
      const snapshot: unknown = JSON.parse(text);
      const result = await databaseApi.import(snapshot);
      setDatabaseMessage(
        `Imported ${result.rows} rows across ${result.tables} tables. The previous state was saved as ${result.undoSnapshot}.`,
      );
      toast.success('The database was imported.');
      databaseQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The database could not be imported.';
      setDatabaseError(message);
      toast.error(message);
    } finally {
      setDatabaseBusy(false);
      if (importInput.current) importInput.current.value = '';
    }
  }

  /** Restores the newest snapshot that was written by the panel. */
  async function recoverDatabase(file?: string) {
    setDatabaseBusy(true);
    setDatabaseError(null);
    setDatabaseMessage(null);
    try {
      const result = await databaseApi.recover(file);
      setDatabaseMessage(`Recovered ${result.rows} rows from ${result.recoveredFrom}.`);
      toast.success('The database was recovered.');
      databaseQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The database could not be recovered.';
      setDatabaseError(message);
      toast.error(message);
    } finally {
      setDatabaseBusy(false);
    }
  }

  async function revoke(id: number | string) {    setRevoking(id);
    try {
      await authApi.revokeSession(id);
      toast.success('Session revoked.');
      sessionsQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The session could not be revoked.');
    } finally {
      setRevoking(null);
    }
  }

  const writable = can('settings:manage');

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-description">
            Panel configuration and the sessions signed in to this account.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" onClick={() => { settingsQuery.reload(); sessionsQuery.reload(); }}>
            <IconRefresh size={14} />
            Refresh
          </Button>
          <Button
            variant="primary"
            onClick={() => void save()}
            loading={saving}
            disabled={!writable || !dirty}
          >
            Save settings
          </Button>
        </div>
      </div>

      {settingsQuery.error && <ErrorState error={settingsQuery.error} onRetry={settingsQuery.reload} />}

      <Card title="Panel settings" subtitle="Non-secret configuration exposed by the server">
        {settingsQuery.initialLoading ? (
          <Skeleton height={180} />
        ) : scalars.length === 0 && complex.length === 0 ? (
          <EmptyState
            title="No settings exposed"
            description="The server did not return any panel settings."
            icon={<IconSettings size={20} />}
          />
        ) : (
          <div className="stack gap-4">
            {saveError && <InlineError>{saveError}</InlineError>}
            {saved && <InlineSuccess>Settings saved.</InlineSuccess>}

            {scalars.length > 0 && (
              <div className="grid grid-2" style={{ gap: 'var(--sp-4)' }}>
                {scalars.map(([key, value]) => (
                  <Field key={key} label={key} htmlFor={`setting-${key}`}>
                    {typeof value === 'boolean' ? (
                      <label className="switch" htmlFor={`setting-${key}`}>
                        <input
                          id={`setting-${key}`}
                          type="checkbox"
                          checked={Boolean(draft[key])}
                          disabled={!writable}
                          onChange={(event) =>
                            setDraft((previous) => ({ ...previous, [key]: event.target.checked }))
                          }
                        />
                        <span className="text-sm text-muted">{draft[key] ? 'Enabled' : 'Disabled'}</span>
                      </label>
                    ) : (
                      <input
                        id={`setting-${key}`}
                        className="input"
                        type={typeof value === 'number' ? 'number' : 'text'}
                        value={String(draft[key] ?? '')}
                        disabled={!writable}
                        onChange={(event) =>
                          setDraft((previous) => ({
                            ...previous,
                            [key]:
                              typeof value === 'number'
                                ? Number(event.target.value)
                                : event.target.value,
                          }))
                        }
                      />
                    )}
                  </Field>
                ))}
              </div>
            )}

            {complex.length > 0 && (
              <div className="stack gap-3">
                <p className="section-title">Read-only values</p>
                <div className="kv-list">
                  {complex.map(([key, value]) => (
                    <div className="kv-row" key={key}>
                      <span className="kv-key">{key}</span>
                      <span className="kv-value mono text-xs truncate" style={{ maxWidth: 420 }}>
                        {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card
        title="Panel logo"
        subtitle="Shown in the sidebar instead of the default mark. The file is stored by the panel, so it survives a restart."
      >
        <div className="row gap-3">
          {logo ? (
            <img src={logo} alt="Panel logo" style={{ width: 48, height: 48, objectFit: 'contain' }} />
          ) : (
            <span className="text-sm text-muted">No logo uploaded.</span>
          )}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="input"
            onChange={(event) => setLogoFile(event.target.files?.[0] ?? null)}
          />
          <Button variant="default" disabled={!logoFile} loading={busy} onClick={() => void uploadLogo()}>
            <IconUpload size={14} />
            Upload
          </Button>
          {logo && (
            <Button variant="ghost" disabled={busy} onClick={() => void removeLogo()}>
              Remove
            </Button>
          )}
        </div>
      </Card>

      <Card
        title="Database"
        subtitle="The panel records: accounts, permissions, scheduled tasks, plugin metadata and panel settings. Plugin jars and Minecraft worlds stay in file storage and are never touched by these operations."
      >
        {databaseError && <InlineError>{databaseError}</InlineError>}
        {databaseMessage && <InlineSuccess>{databaseMessage}</InlineSuccess>}

        {databaseQuery.initialLoading ? (
          <Skeleton height={140} />
        ) : databaseQuery.data ? (
          <div className="stack gap-4">
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Engine</span>
                <span className="kv-value">{databaseQuery.data.engine}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">File</span>
                <span className="kv-value mono text-xs truncate" style={{ maxWidth: 420 }}>
                  {databaseQuery.data.file}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Size</span>
                <span className="kv-value">{formatBytes(databaseQuery.data.sizeBytes)}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Integrity</span>
                <span className="kv-value">
                  <Badge tone={databaseQuery.data.integrity === 'ok' ? 'success' : 'danger'}>
                    {databaseQuery.data.integrity}
                  </Badge>
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Hosted allocation</span>
                <span className="kv-value text-sm">{databaseQuery.data.allocation.message}</span>
              </div>
            </div>

            <div className="row gap-2">
              <Button
                variant="primary"
                loading={databaseBusy}
                disabled={!writable}
                onClick={() => void exportDatabase()}
              >
                <IconDownload size={14} />
                Export database
              </Button>
              <Button variant="default" disabled={!writable || databaseBusy} onClick={() => importInput.current?.click()}>
                <IconUpload size={14} />
                Import a snapshot
              </Button>
              <Button
                variant="ghost"
                disabled={!writable || databaseBusy || databaseQuery.data.snapshots.length === 0}
                onClick={() => void recoverDatabase()}
              >
                <IconRefresh size={14} />
                Recover from newest snapshot
              </Button>
              <input
                ref={importInput}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void importDatabase(file);
                }}
              />
            </div>

            {databaseQuery.data.snapshots.length > 0 && (
              <div className="stack gap-2">
                <p className="section-title">Snapshots</p>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">File</th>
                        <th scope="col" className="text-right">
                          Size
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
                      {databaseQuery.data.snapshots.map((snapshot) => (
                        <tr key={snapshot.file}>
                          <td className="mono text-xs">{snapshot.file}</td>
                          <td className="text-right text-xs">{formatBytes(snapshot.size)}</td>
                          <td className="text-right text-xs text-muted">
                            {formatDateTime(snapshot.createdAt)}
                          </td>
                          <td className="text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!writable || databaseBusy}
                              onClick={() => void recoverDatabase(snapshot.file)}
                            >
                              Recover
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : (
          <EmptyState
            title="No database information"
            description="The server did not report the database status."
            icon={<IconSettings size={20} />}
          />
        )}
      </Card>

      <Card title="Active sessions" subtitle="Browsers currently signed in to your account" flush>
        {sessionsQuery.error ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={sessionsQuery.error} onRetry={sessionsQuery.reload} />
          </div>
        ) : sessionsQuery.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={120} />
          </div>
        ) : (sessionsQuery.data?.length ?? 0) === 0 ? (
          <EmptyState title="No other sessions" description="Only this browser is signed in." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Session</th>
                  <th scope="col">Address</th>
                  <th scope="col" className="text-right">
                    Created
                  </th>
                  <th scope="col" className="text-right">
                    Last seen
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {sessionsQuery.data?.map((session) => (
                  <tr key={String(session.id)}>
                    <td>
                      <div className="stack" style={{ minWidth: 0 }}>
                        <span className="truncate text-sm">
                          {session.current ? 'This device' : 'Other session'}
                        </span>
                        <span className="text-xs text-muted truncate">
                          {session.userAgent ?? 'Unknown client'}
                        </span>
                      </div>
                    </td>
                    <td className="mono text-xs text-muted">{session.ip ?? '—'}</td>
                    <td className="text-right text-xs text-muted">
                      {session.createdAt ? formatDateTime(session.createdAt) : '—'}
                    </td>
                    <td className="text-right text-xs text-muted">
                      {session.lastSeenAt ? formatRelative(session.lastSeenAt) : '—'}
                    </td>
                    <td>
                      <div className="table-actions">
                        {session.current ? (
                          <Badge tone="accent">Current</Badge>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            aria-label="Revoke session"
                            title="Revoke session"
                            loading={revoking === session.id}
                            onClick={() => void revoke(session.id)}
                          >
                            <IconTrash size={14} />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="About"><p>Kingdactyl — created by kayden-pixel. Independently self-hosted.</p><a href="https://discord.gg/uwDzfsysVs" target="_blank" rel="noreferrer">Community Discord</a></Card>
      <Card title="Account">
        <div className="kv-list">
          <div className="kv-row">
            <span className="kv-key">Signed in as</span>
            <span className="kv-value">{user?.username ?? '—'}</span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Role</span>
            <span className="kv-value" style={{ textTransform: 'capitalize' }}>
              {user?.role ?? '—'}
            </span>
          </div>
          <div className="kv-row">
            <span className="kv-key">Last login</span>
            <span className="kv-value text-xs">{formatDateTime(user?.lastLoginAt)}</span>
          </div>
        </div>
        <div style={{ marginTop: 'var(--sp-4)' }}>
          <Button variant="danger" onClick={() => void logout()}>
            Sign out of this panel
          </Button>
        </div>
      </Card>
      {can('settings:manage') && <DiscordConfiguration />}
      {can('settings:manage') && <AIConfiguration />}
    </div>
  );
}
