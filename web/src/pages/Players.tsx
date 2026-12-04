import { useCallback, useMemo, useState } from 'react';
import { players as playersApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import { useSocket, useSocketEvent } from '../hooks/useSocket';
import type { PlayerHistoryEntry, PlayerSummary, WhitelistEntry } from '../lib/types';
import { formatDateTime, formatRelative } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Modal,
  Skeleton,
} from '../components/ui';
import { IconBan, IconGavel, IconRefresh, IconUsers } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

type Dialog = 'kick' | 'ban' | 'announce' | 'whitelist' | 'op' | null;

export function PlayersPage() {
  const toast = useToast();
  const { can } = useAuth();
  const { socket } = useSocket();

  const [selected, setSelected] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState('');
  const [duration, setDuration] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState(false);

  const listQuery = useAsync(() => playersApi.list(), []);
  const whitelistQuery = useAsync(() => playersApi.whitelist(), []);
  const opsQuery = useAsync(() => playersApi.ops(), []);
  const historyQuery = useAsync(
    () => (selected ? playersApi.history(selected) : Promise.resolve({ entries: [] })),
    [selected],
    selected !== null,
  );

  useSocketEvent<PlayerSummary[]>(socket, 'players', (updated) => {
    listQuery.setData((previous) =>
      previous
        ? { ...previous, players: updated, online: updated.filter((entry) => entry.online).length }
        : previous,
    );
  });

  const players = listQuery.data?.players ?? [];
  const onlineCount = listQuery.data?.online ?? 0;

  const selectedPlayer = useMemo(
    () => players.find((entry) => entry.name === selected) ?? null,
    [players, selected],
  );

  const refreshAll = useCallback(() => {
    listQuery.reload();
    whitelistQuery.reload();
    opsQuery.reload();
    if (selected) historyQuery.reload();
  }, [listQuery, whitelistQuery, opsQuery, historyQuery, selected]);

  async function runAction(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    try {
      await action();
      toast.success(message);
      setDialog(null);
      setReason('');
      setDuration('');
      refreshAll();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The action failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Players</h1>
          <p className="page-description">
            Online players, moderation controls, whitelist and server operators.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="ghost"
            onClick={() => setDialog('announce')}
            disabled={!can('players:moderate')}
          >
            <IconUsers size={14} />
            Announce
          </Button>
          <Button variant="ghost" onClick={refreshAll}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      <div className="grid grid-4">
        <Stat label="Online now" value={listQuery.initialLoading ? null : String(onlineCount)} />
        <Stat label="Total tracked" value={listQuery.initialLoading ? null : String(players.length)} />
        <Stat
          label="Whitelisted"
          value={whitelistQuery.initialLoading ? null : String(whitelistQuery.data?.entries.length ?? 0)}
        />
        <Stat
          label="Operators"
          value={opsQuery.initialLoading ? null : String(opsQuery.data?.entries.length ?? 0)}
        />
      </div>

      <div className="split">
        <Card title="Player list" flush>
          {listQuery.error ? (
            <div style={{ padding: 'var(--sp-4)' }}>
              <ErrorState error={listQuery.error} onRetry={listQuery.reload} />
            </div>
          ) : listQuery.initialLoading ? (
            <div style={{ padding: 'var(--sp-4)' }}>
              <Skeleton height={220} />
            </div>
          ) : players.length === 0 ? (
            <EmptyState
              title="No players yet"
              description="Players appear here once they connect to the server."
              icon={<IconUsers size={20} />}
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Player</th>
                    <th scope="col">State</th>
                    <th scope="col" className="text-right">
                      Ping
                    </th>
                    <th scope="col">Flags</th>
                  </tr>
                </thead>
                <tbody>
                  {players.map((player) => (
                    <tr
                      key={player.name}
                      className={selected === player.name ? 'selected' : ''}
                      onClick={() => setSelected(player.name)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td>
                        <div className="file-name-cell">
                          <span className="avatar">{player.name.slice(0, 2)}</span>
                          <span className="truncate">{player.name}</span>
                        </div>
                      </td>
                      <td>
                        <div className="row gap-2">
                          <span
                            className={`status-dot ${player.online ? 'online' : 'offline'}`}
                            aria-hidden="true"
                          />
                          <span className="text-xs">{player.online ? 'Online' : 'Offline'}</span>
                        </div>
                      </td>
                      <td className="text-right mono text-xs">
                        {player.ping !== null ? `${player.ping} ms` : '—'}
                      </td>
                      <td>
                        <div className="row gap-1">
                          {player.op && <Badge tone="accent">OP</Badge>}
                          {player.whitelisted && <Badge tone="success">WL</Badge>}
                          {player.banned && <Badge tone="danger">Banned</Badge>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="stack gap-4">
          <Card title="Player details">
            {!selectedPlayer ? (
              <EmptyState
                title="No player selected"
                description="Choose a player from the list to see their details and moderation actions."
              />
            ) : (
              <div className="stack gap-4">
                <div className="kv-list">
                  <Row label="Name" value={selectedPlayer.name} />
                  <Row label="UUID" value={selectedPlayer.uuid ?? 'Unknown'} />
                  <Row label="World" value={selectedPlayer.world ?? 'Not online'} />
                  <Row
                    label="Position"
                    value={
                      selectedPlayer.position
                        ? `${selectedPlayer.position.x.toFixed(1)}, ${selectedPlayer.position.y.toFixed(1)}, ${selectedPlayer.position.z.toFixed(1)}`
                        : 'Not online'
                    }
                  />
                  <Row
                    label="Ping"
                    value={selectedPlayer.ping !== null ? `${selectedPlayer.ping} ms` : 'Not online'}
                  />
                  <Row
                    label="First seen"
                    value={
                      selectedPlayer.firstSeen
                        ? `${formatDateTime(selectedPlayer.firstSeen)} (${formatRelative(selectedPlayer.firstSeen)})`
                        : 'Never connected'
                    }
                  />
                  <Row
                    label="Last seen"
                    value={
                      selectedPlayer.lastSeen
                        ? `${formatDateTime(selectedPlayer.lastSeen)} (${formatRelative(selectedPlayer.lastSeen)})`
                        : 'Never connected'
                    }
                  />
                </div>

                <div className="btn-group">
                  <Button
                    size="sm"
                    onClick={() => {
                      setSelected(selectedPlayer.name);
                      setDialog('kick');
                    }}
                    disabled={!can('players:moderate')}
                  >
                    Kick
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setSelected(selectedPlayer.name);
                      setDialog('ban');
                    }}
                    disabled={!can('players:moderate')}
                  >
                    <IconBan size={13} />
                    Ban
                  </Button>
                  <Button
                    size="sm"
                    variant="success"
                    onClick={() => {
                      setSelected(selectedPlayer.name);
                      setDialog('op');
                    }}
                    disabled={!can('players:op')}
                  >
                    <IconGavel size={13} />
                    Toggle OP
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <Card title="Connection history" subtitle="Recent joins, leaves and moderation events" flush>
            {historyQuery.error ? (
              <div style={{ padding: 'var(--sp-4)' }}>
                <ErrorState error={historyQuery.error} onRetry={historyQuery.reload} />
              </div>
            ) : historyQuery.initialLoading ? (
              <div style={{ padding: 'var(--sp-4)' }}>
                <Skeleton height={140} />
              </div>
            ) : (historyQuery.data?.entries.length ?? 0) === 0 ? (
              <EmptyState title="No history" description="This player has no recorded activity." />
            ) : (
              <div className="table-wrap" style={{ maxHeight: 280, overflowY: 'auto' }}>
                <table className="table">
                  <tbody>
                    {historyQuery.data?.entries.map((entry: PlayerHistoryEntry) => (
                      <tr key={entry.id}>
                        <td>
                          <Badge
                            tone={
                              entry.action === 'ban' || entry.action === 'kick'
                                ? 'danger'
                                : entry.action === 'join'
                                  ? 'success'
                                  : 'neutral'
                            }
                          >
                            {entry.action}
                          </Badge>
                        </td>
                        <td className="text-xs text-muted truncate">{entry.detail ?? ''}</td>
                        <td className="text-right text-xs text-muted">{formatDateTime(entry.at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      </div>

      <div className="grid grid-2">
        <WhitelistCard
          entries={whitelistQuery.data?.entries ?? []}
          loading={whitelistQuery.initialLoading}
          error={whitelistQuery.error}
          canManage={can('players:moderate')}
          onAdd={(name) =>
            void runAction(() => playersApi.addWhitelist(name), `${name} added to the whitelist.`)
          }
          onRemove={(name) =>
            void runAction(() => playersApi.removeWhitelist(name), `${name} removed from the whitelist.`)
          }
        />
        <OpsCard
          entries={opsQuery.data?.entries ?? []}
          loading={opsQuery.initialLoading}
          error={opsQuery.error}
          canManage={can('players:op')}
          onAdd={(name) => void runAction(() => playersApi.addOp(name), `${name} is now an operator.`)}
          onRemove={(name) => void runAction(() => playersApi.removeOp(name), `${name} is no longer an operator.`)}
        />
      </div>

      {dialog === 'kick' && selected && (
        <Modal
          title={`Kick ${selected}`}
          description="The player is disconnected with the reason below."
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() =>
                  void runAction(
                    () => playersApi.kick(selected, reason || 'Kicked by an operator'),
                    `${selected} was kicked.`,
                  )
                }
              >
                Kick
              </Button>
            </>
          }
        >
          <Field label="Reason" htmlFor="kick-reason">
            <input
              id="kick-reason"
              className="input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Optional reason shown to the player"
              autoFocus
            />
          </Field>
        </Modal>
      )}

      {dialog === 'ban' && selected && (
        <Modal
          title={`Ban ${selected}`}
          description="Adds the player to the server ban list."
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={busy}
                onClick={() =>
                  void runAction(
                    () =>
                      playersApi.ban(
                        selected,
                        reason || 'Banned by an operator',
                        duration ? Number(duration) : undefined,
                      ),
                    `${selected} was banned.`,
                  )
                }
              >
                <IconBan size={14} />
                Ban
              </Button>
            </>
          }
        >
          <Field label="Reason" htmlFor="ban-reason">
            <input
              id="ban-reason"
              className="input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Reason recorded in the ban list"
              autoFocus
            />
          </Field>
          <Field
            label="Duration in minutes"
            htmlFor="ban-duration"
            hint="Leave empty for a permanent ban."
          >
            <input
              id="ban-duration"
              className="input"
              type="number"
              min={1}
              value={duration}
              onChange={(event) => setDuration(event.target.value)}
            />
          </Field>
        </Modal>
      )}

      {dialog === 'announce' && (
        <Modal
          title="Broadcast announcement"
          description="The message is sent to every player currently online."
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={announcement.trim().length === 0}
                onClick={() =>
                  void runAction(
                    () => playersApi.announce(announcement),
                    'Announcement sent to online players.',
                  )
                }
              >
                Send
              </Button>
            </>
          }
        >
          <Field label="Message" htmlFor="announce-message" required>
            <textarea
              id="announce-message"
              className="textarea"
              value={announcement}
              onChange={(event) => setAnnouncement(event.target.value)}
              placeholder="Server restarting in 5 minutes"
              autoFocus
            />
          </Field>
        </Modal>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {value === null ? <Skeleton width="40%" height={24} /> : <span className="stat-value">{value}</span>}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="kv-row">
      <span className="kv-key">{label}</span>
      <span className="kv-value mono text-xs">{value}</span>
    </div>
  );
}

function WhitelistCard({
  entries,
  loading,
  error,
  canManage,
  onAdd,
  onRemove,
}: {
  entries: WhitelistEntry[];
  loading: boolean;
  error: Error | null;
  canManage: boolean;
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <Card
      title="Whitelist"
      subtitle={`${entries.length} player${entries.length === 1 ? '' : 's'} allowed to join`}
      flush
    >
      <div className="row gap-2" style={{ padding: 'var(--sp-3) var(--sp-4)', borderBottom: '1px solid var(--border-subtle)' }}>
        <input
          className="input grow"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Player name"
          aria-label="Player name to whitelist"
        />
        <Button
          size="sm"
          variant="primary"
          disabled={!canManage || name.trim().length === 0}
          loading={busy}
          onClick={() => {
            setBusy(true);
            onAdd(name.trim());
            setName('');
            window.setTimeout(() => setBusy(false), 400);
          }}
        >
          Add
        </Button>
      </div>
      {error ? (
        <div style={{ padding: 'var(--sp-4)' }}>
          <ErrorState error={error} />
        </div>
      ) : loading ? (
        <div style={{ padding: 'var(--sp-4)' }}>
          <Skeleton height={60} />
        </div>
      ) : entries.length === 0 ? (
        <EmptyState title="Whitelist is empty" description="Add players to restrict who can join." />
      ) : (
        <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
          <table className="table">
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.name}>
                  <td className="truncate">{entry.name}</td>
                  <td className="text-right text-xs text-muted">
                    {entry.addedAt ? formatDateTime(entry.addedAt) : '—'}
                  </td>
                  <td className="text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!canManage}
                      onClick={() => onRemove(entry.name)}
                    >
                      Remove
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function OpsCard({
  entries,
  loading,
  error,
  canManage,
  onAdd,
  onRemove,
}: {
  entries: WhitelistEntry[];
  loading: boolean;
  error: Error | null;
  canManage: boolean;
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  return (
    <Card title="Operators" subtitle={`${entries.length} operator${entries.length === 1 ? '' : 's'}`} flush>
      <div className="row gap-2" style={{ padding: 'var(--sp-3) var(--sp-4)', borderBottom: '1px solid var(--border-subtle)' }}>
        <input
          className="input grow"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Player name"
          aria-label="Player name to promote"
        />
        <Button
          size="sm"
          variant="primary"
          disabled={!canManage || name.trim().length === 0}
          loading={busy}
          onClick={() => {
            setBusy(true);
            onAdd(name.trim());
            setName('');
            window.setTimeout(() => setBusy(false), 400);
          }}
        >
          Promote
        </Button>
      </div>
      {error ? (
        <div style={{ padding: 'var(--sp-4)' }}>
          <ErrorState error={error} />
        </div>
      ) : loading ? (
        <div style={{ padding: 'var(--sp-4)' }}>
          <Skeleton height={60} />
        </div>
      ) : entries.length === 0 ? (
        <EmptyState title="No operators" description="Promote a player to give them operator rights." />
      ) : (
        <div className="table-wrap" style={{ maxHeight: 260, overflowY: 'auto' }}>
          <table className="table">
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.name}>
                  <td className="truncate">{entry.name}</td>
                  <td className="text-right text-xs text-muted">
                    {entry.addedAt ? formatDateTime(entry.addedAt) : '—'}
                  </td>
                  <td className="text-right">
                    <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => onRemove(entry.name)}>
                      Demote
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

