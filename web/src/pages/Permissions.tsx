import { useState } from 'react';
import { auth as authApi, locks as locksApi, permissions as permissionsApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { PanelUser } from '../lib/types';
import { PERMISSIONS, ROLES, SECTIONS, type Role } from '@contract';
import { formatDateTime } from '../lib/format';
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
import { IconPlus, IconRefresh, IconShield, IconTrash } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

/**
 * `GET /api/permissions/users` is documented without a payload shape, so the
 * panel accepts either a bare array or a `{ users: [...] }` envelope.
 */
function normaliseUsers(payload: PanelUser[] | { users: PanelUser[] }): PanelUser[] {
  return Array.isArray(payload) ? payload : (payload.users ?? []);
}

/** The first eight characters of the immutable account identifier. */
function shortId(accountId?: string): string {
  return accountId ? `${accountId.slice(0, 8)}…` : '—';
}

/**
 * What each role means.
 *
 * The lower ranks hold no panel sections, so they cannot sign in to the
 * panel at all. The text says so rather than leaving it implied.
 */
const ROLE_SUMMARY: Record<string, string> = {
  owner: 'Full control over the panel, the server, the backups and the locks.',
  'co-owner': 'Everything the owner can do except the panel settings and the resource locks.',
  ceo: 'Views the whole server, manages staff and reads the audit log.',
  manager: 'Runs the server, the files, the plugins and the players.',
  administrator: 'Runs the server, the files, the plugins and the players.',
  admin: 'Legacy name for the administrator rank.',
  moderator: 'A staff record without panel access.',
  member: 'A staff record without panel access.',
};

/**
 * The section picker.
 *
 * A permission only counts when the account holds the section it belongs to,
 * so the sections are what actually decides what a staff member can reach.
 * Leaving every box unchecked keeps the role's own default sections.
 */
function SectionPicker({
  value,
  onChange,
  idPrefix,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}) {
  return (
    <fieldset style={{ border: 'none', padding: 0, margin: '0 0 var(--sp-3)' }}>
      <legend className="field-label">Panel sections</legend>
      <p className="text-xs text-muted" style={{ margin: '0 0 var(--sp-2)' }}>
        A permission only applies when the account holds the section it belongs to. Leave every box
        unchecked to use the role&apos;s own sections.
      </p>
      <div className="chip-row">
        {SECTIONS.map((section) => {
          const id = `${idPrefix}-${section}`;
          const checked = value.includes(section);
          return (
            <label className="badge" key={section} htmlFor={id} style={{ cursor: 'pointer' }}>
              <input
                id={id}
                type="checkbox"
                checked={checked}
                onChange={() => {
                  onChange(
                    checked ? value.filter((entry) => entry !== section) : [...value, section],
                  );
                }}
              />{' '}
              {section}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function PermissionsPage() {
  const toast = useToast();
  const { can, user: currentUser, refresh: refreshSession } = useAuth();

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PanelUser | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PanelUser | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('moderator');
  const [sections, setSections] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [lockPath, setLockPath] = useState('');
  const [lockKind, setLockKind] = useState<'file' | 'plugin' | 'config'>('plugin');
  const [lockReason, setLockReason] = useState('');
  const [lockBusy, setLockBusy] = useState(false);
  const [lockMessage, setLockMessage] = useState<string | null>(null);

  const [revokeTarget, setRevokeTarget] = useState<PanelUser | null>(null);
  const [revokeReason, setRevokeReason] = useState('');

  const [myUsername, setMyUsername] = useState(currentUser?.username ?? '');
  const [myPassword, setMyPassword] = useState('');
  const [myError, setMyError] = useState<string | null>(null);
  const [myBusy, setMyBusy] = useState(false);

  const query = useAsync(async () => normaliseUsers(await permissionsApi.users()), []);
  const users = query.data ?? [];

  const lockQuery = useAsync(async () => {
    if (!can('resources:lock')) return { locks: [], pluginFiles: [] };
    return locksApi.list();
  }, [can('resources:lock')]);

  async function submitCreate() {
    setFormError(null);
    if (username.trim().length === 0) {
      setFormError('A username is required.');
      return;
    }
    if (password.length < 12) {
      setFormError('The password must be at least 12 characters long.');
      return;
    }
    setBusy(true);
    try {
      await permissionsApi.create(username.trim(), password, role, sections);
      toast.success(`Created ${username.trim()}.`);
      setCreating(false);
      setUsername('');
      setPassword('');
      query.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The user could not be created.';
      setFormError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function submitEdit() {
    if (!editing) return;
    setFormError(null);
    if (password.length > 0 && password.length < 12) {
      setFormError('The password must be at least 12 characters long.');
      return;
    }
    setBusy(true);
    try {
      await permissionsApi.update(editing.id, {
        role,
        username: username.trim().length > 0 ? username.trim() : undefined,
        sections,
        ...(password.length > 0 ? { password } : {}),
      });
      toast.success(`Updated ${editing.username}.`);
      setEditing(null);
      setPassword('');
      query.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The user could not be updated.';
      setFormError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleDisabled(user: PanelUser) {
    const next = user.disabled ? 'enable' : 'disable';
    setBusy(true);
    try {
      await permissionsApi.setState(user.id, next);
      toast.success(next === 'disable' ? `Disabled ${user.username}.` : `Enabled ${user.username}.`);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The account could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  async function submitMyAccount() {
    setMyError(null);
    if (myPassword.length > 0 && myPassword.length < 12) {
      setMyError('The password must be at least 12 characters long.');
      return;
    }
    if (myUsername.trim().length < 3) {
      setMyError('The username must be at least 3 characters long.');
      return;
    }
    setMyBusy(true);
    try {
      await authApi.updateMe({
        username: myUsername.trim(),
        ...(myPassword.length > 0 ? { password: myPassword } : {}),
      });
      setMyPassword('');
      await refreshSession();
      toast.success('Your account was updated.');
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Your account could not be updated.';
      setMyError(message);
    } finally {
      setMyBusy(false);
    }
  }

  async function removeUser() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await permissionsApi.remove(deleteTarget.id);
      toast.success(`Deleted ${deleteTarget.username}.`);
      setDeleteTarget(null);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The user could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  async function createLock() {
    const target = lockPath.trim();
    if (target.length === 0) {
      setLockMessage('A path is required.');
      return;
    }
    setLockBusy(true);
    setLockMessage(null);
    try {
      await locksApi.create(target, lockKind, lockReason.trim() || undefined);
      toast.success(`Locked ${target}.`);
      setLockPath('');
      setLockReason('');
      lockQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The resource could not be locked.';
      setLockMessage(message);
      toast.error(message);
    } finally {
      setLockBusy(false);
    }
  }

  async function removeLock(target: string) {
    try {
      await locksApi.remove(target);
      toast.success(`Unlocked ${target}.`);
      lockQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The lock could not be removed.');
    }
  }

  async function revokeSessions() {
    if (!revokeTarget?.accountId) return;
    setBusy(true);
    try {
      const result = await locksApi.revokeSessions(revokeTarget.accountId, revokeReason.trim() || undefined);
      toast.success(`Revoked ${result.revoked} session(s) for ${revokeTarget.username}.`);
      setRevokeTarget(null);
      setRevokeReason('');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The sessions could not be revoked.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Permissions</h1>
          <p className="page-description">
            Panel operators and the role each one holds.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="primary"
            onClick={() => {
              setFormError(null);
              setUsername('');
              setPassword('');
              setRole('moderator');
              setSections([]);
              setCreating(true);
            }}
            disabled={!can('permissions:manage')}
          >
            <IconPlus size={14} />
            Add operator
          </Button>
          <Button variant="ghost" onClick={query.reload}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {query.error && <ErrorState error={query.error} onRetry={query.reload} />}

      <Card title="Panel users" flush>
        {query.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={120} />
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            title="No users"
            description="Add an operator to give someone access to this panel."
            icon={<IconShield size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Account ID</th>
                  <th scope="col">Role</th>
                  <th scope="col">Sections</th>
                  <th scope="col">Status</th>
                  <th scope="col">Created</th>
                  <th scope="col" className="text-right">
                    Last login
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={String(user.id)}>
                    <td>
                      <div className="file-name-cell">
                        <span className="avatar">{user.username.slice(0, 2)}</span>
                        <span className="truncate">{user.username}</span>
                      </div>
                    </td>
                    <td className="mono text-xs text-muted" title={user.accountId}>
                      {shortId(user.accountId)}
                    </td>
                    <td>
                      <div className="row gap-2">
                        <Badge tone={user.role === 'owner' ? 'accent' : user.role === 'admin' ? 'purple' : 'neutral'}>
                          {user.role}
                        </Badge>
                        {user.isOwner && (
                          <Badge tone="accent">owner binding</Badge>
                        )}
                      </div>
                    </td>
                    <td>
                      {user.isOwner ? (
                        <span className="text-xs text-muted">all sections</span>
                      ) : (user.sections ?? []).length === 0 ? (
                        <span className="text-xs text-muted">none</span>
                      ) : (
                        <div className="chip-row">
                          {(user.sections ?? []).map((section) => (
                            <span className="badge" key={section}>
                              {section}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      {user.disabled ? (
                        <Badge tone="danger">disabled</Badge>
                      ) : (
                        <Badge tone="success">active</Badge>
                      )}
                    </td>
                    <td className="text-xs text-muted">{formatDateTime(user.createdAt)}</td>
                    <td className="text-right text-xs text-muted">{formatDateTime(user.lastLoginAt)}</td>
                    <td>
                      <div className="table-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('permissions:manage')}
                          onClick={() => {
                            setFormError(null);
                            setEditing(user);
                            setUsername(user.username);
                            setRole((ROLES as readonly string[]).includes(user.role) ? (user.role as Role) : 'moderator');
                            setSections(user.sections ?? []);
                            setPassword('');
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('permissions:manage') || user.isOwner}
                          title={user.isOwner ? 'The owner account cannot be disabled' : undefined}
                          onClick={() => void toggleDisabled(user)}
                        >
                          {user.disabled ? 'Enable' : 'Disable'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('resources:lock') || user.isOwner || !user.accountId}
                          title="Revoke every session this account holds"
                          onClick={() => {
                            setRevokeTarget(user);
                            setRevokeReason('');
                          }}
                        >
                          Revoke sessions
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label={`Delete ${user.username}`}
                          title="Delete"
                          disabled={!can('permissions:manage') || user.isOwner}
                          onClick={() => setDeleteTarget(user)}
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

      {can('resources:lock') && (
        <Card
          title="Resource locks"
          subtitle="A locked resource cannot be edited, deleted, replaced or updated by anybody except the owner. Locking a folder protects everything inside it. Refused attempts are recorded in the audit log."
        >
          {lockMessage && <InlineSuccess>{lockMessage}</InlineSuccess>}
          <div className="grid grid-3">
            <Field label="Path" htmlFor="lock-path" hint="For example plugins/Example.jar or plugins">
              <input
                id="lock-path"
                className="input"
                value={lockPath}
                onChange={(event) => setLockPath(event.target.value)}
                placeholder="plugins/Example.jar"
              />
            </Field>
            <Field label="Kind" htmlFor="lock-kind">
              <select
                id="lock-kind"
                className="select"
                value={lockKind}
                onChange={(event) => setLockKind(event.target.value as 'file' | 'plugin' | 'config')}
              >
                <option value="plugin">plugin</option>
                <option value="config">config</option>
                <option value="file">file</option>
              </select>
            </Field>
            <Field label="Reason" htmlFor="lock-reason" hint="Shown when somebody is refused.">
              <input
                id="lock-reason"
                className="input"
                value={lockReason}
                onChange={(event) => setLockReason(event.target.value)}
              />
            </Field>
          </div>
          <div className="row gap-2" style={{ marginTop: 'var(--sp-3)' }}>
            <Button variant="primary" loading={lockBusy} onClick={() => void createLock()}>
              Lock resource
            </Button>
            <Button variant="ghost" onClick={lockQuery.reload}>
              <IconRefresh size={14} />
              Refresh
            </Button>
          </div>

          <div className="table-wrap" style={{ marginTop: 'var(--sp-4)' }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Path</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Reason</th>
                  <th scope="col">Locked by</th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {(lockQuery.data?.locks ?? []).map((lock) => (
                  <tr key={lock.id}>
                    <td className="mono text-xs">{lock.path}</td>
                    <td>
                      <Badge tone="neutral">{lock.kind}</Badge>
                    </td>
                    <td className="text-xs text-muted">{lock.reason ?? '—'}</td>
                    <td className="text-xs text-muted">{lock.lockedBy}</td>
                    <td className="text-right">
                      <Button size="sm" variant="ghost" onClick={() => void removeLock(lock.path)}>
                        Unlock
                      </Button>
                    </td>
                  </tr>
                ))}
                {(lockQuery.data?.locks ?? []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="text-sm text-muted">
                      Nothing is locked.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card
        title="My account"
        subtitle="Change the username and password of the account you are signed in with. The account identifier stays the same, so ownership is not affected."
      >
        {myError && <InlineError>{myError}</InlineError>}
        <div className="grid grid-2">
          <Field label="Username" htmlFor="my-username" required>
            <input
              id="my-username"
              className="input"
              value={myUsername}
              onChange={(event) => setMyUsername(event.target.value)}
              autoComplete="username"
            />
          </Field>
          <Field label="New password" htmlFor="my-password" hint="At least 12 characters. Leave empty to keep it.">
            <input
              id="my-password"
              className="input"
              type="password"
              value={myPassword}
              onChange={(event) => setMyPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
        </div>
        <div className="row gap-2" style={{ marginTop: 'var(--sp-3)' }}>
          <Button variant="primary" loading={myBusy} onClick={() => void submitMyAccount()}>
            Save my account
          </Button>
          <span className="text-xs text-muted">
            Account ID <span className="mono">{shortId(currentUser?.accountId)}</span> · role{' '}
            <span className="mono">{currentUser?.role}</span>
          </span>
        </div>
      </Card>

      <Card
        title="Roles"
        subtitle="Roles are enforced by the server. The permission strings below are the complete set the backend recognises."
      >
        <div className="grid grid-3">
          {ROLES.map((entry) => (
            <div className="stat" key={entry}>
              <span className="stat-label">
                <IconShield size={13} />
                {entry}
              </span>
              <span className="stat-meta">
                {ROLE_SUMMARY[entry] ?? 'A staff record without panel access.'}
              </span>
            </div>
          ))}
        </div>
        <details style={{ marginTop: 'var(--sp-4)' }}>
          <summary className="field-label" style={{ cursor: 'pointer' }}>
            All permission strings
          </summary>
          <div className="chip-row" style={{ marginTop: 'var(--sp-3)' }}>
            {PERMISSIONS.map((permission) => (
              <span className="badge" key={permission}>
                {permission}
              </span>
            ))}
          </div>
        </details>
      </Card>

      {creating && (
        <Modal
          title="Add operator"
          description="The account can sign in to this panel immediately."
          onClose={() => setCreating(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void submitCreate()}>
                Create
              </Button>
            </>
          }
        >
          {formError && <InlineError>{formError}</InlineError>}
          <Field label="Username" htmlFor="new-username" required>
            <input
              id="new-username"
              className="input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Password" htmlFor="new-password" hint="At least 12 characters." required>
            <input
              id="new-password"
              className="input"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <Field label="Role" htmlFor="new-role" required>
            <select
              id="new-role"
              className="select"
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
            >
              {ROLES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </Field>
          <SectionPicker value={sections} onChange={setSections} idPrefix="new-section" />
        </Modal>
      )}

      {editing && (
        <Modal
          title={`Edit ${editing.username}`}
          description="Leave the password empty to keep the current one."
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void submitEdit()}>
                Save changes
              </Button>
            </>
          }
        >
          {formError && <InlineError>{formError}</InlineError>}
          <Field label="Username" htmlFor="edit-username" required>
            <input
              id="edit-username"
              className="input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Field label="Role" htmlFor="edit-role" required>
            <select
              id="edit-role"
              className="select"
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
            >
              {ROLES.map((entry) => (
                <option key={entry} value={entry}>
                  {entry}
                </option>
              ))}
            </select>
          </Field>
          <Field label="New password" htmlFor="edit-password" hint="At least 12 characters.">
            <input
              id="edit-password"
              className="input"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
          </Field>
          <SectionPicker value={sections} onChange={setSections} idPrefix="edit-section" />
        </Modal>
      )}

      {revokeTarget && (
        <Modal
          title="Revoke sessions"
          description={`Sign ${revokeTarget.username} out of every device immediately?`}
          onClose={() => setRevokeTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRevokeTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void revokeSessions()}>
                Revoke sessions
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            The account stays active, but every session it holds is signed out. Use this after a
            confirmed serious violation.
          </p>
          <Field label="Reason" htmlFor="revoke-reason" hint="Recorded in the audit log.">
            <input
              id="revoke-reason"
              className="input"
              value={revokeReason}
              onChange={(event) => setRevokeReason(event.target.value)}
            />
          </Field>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="Delete operator"
          description={`Delete ${deleteTarget.username}? Their sessions are revoked.`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void removeUser()}>
                <IconTrash size={14} />
                Delete
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">This action cannot be undone.</p>
        </Modal>
      )}
    </div>
  );
}
