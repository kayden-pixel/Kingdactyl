import { useState } from 'react';
import { minecraft, players as playersApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { InventoryResponse, MinecraftManagementResponse } from '../lib/types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  InlineError,
  Modal,
  Skeleton,
} from '../components/ui';
import {
  IconBan,
  IconBroom,
  IconGavel,
  IconImage,
  IconNetwork,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconServer,
  IconShield,
  IconUpload,
  IconUsers,
  IconWarning,
} from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

/**
 * Minecraft management.
 *
 * Everything here runs through commands the vanilla server understands or
 * through the server's own data files, so no extra plugin is needed.
 */
export function MinecraftPage() {
  const toast = useToast();
  const { can } = useAuth();

  const query = useAsync(async () => minecraft.management(), []);
  const data: MinecraftManagementResponse | undefined = query.data ?? undefined;

  // `motd` and `motdText` hold the operator's edits; until the field is
  // touched the value from the server is shown.
  const [motd, setMotd] = useState<string | null>(null);
  const [motdText, setMotdText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [opName, setOpName] = useState('');
  const [player, setPlayer] = useState('');
  const [reason, setReason] = useState('');
  const [ip, setIp] = useState('');
  const [inventory, setInventory] = useState<InventoryResponse | null>(null);
  const [wipeTarget, setWipeTarget] = useState<string | null>(null);
  const [autoOpName, setAutoOpName] = useState('');
  const [iconFile, setIconFile] = useState<File | null>(null);

  const editable = can('minecraft:manage');

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await action();
      toast.success(success);
      query.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The action could not be completed.');
    } finally {
      setBusy(false);
    }
  }

  async function saveMotd() {
    const value = (motd ?? motdText ?? data?.motd.motd ?? '').trim();
    if (!value) {
      toast.error('The MOTD cannot be empty.');
      return;
    }
    await run(async () => {
      const result = await minecraft.setMotd(value);
      setMotd(result.motd);
      setMotdText(result.motd);
    }, 'The MOTD was saved. It applies after the next server start.');
  }

  async function loadInventory() {
    const name = player.trim();
    if (!name) {
      toast.error('Enter a player name first.');
      return;
    }
    setBusy(true);
    try {
      setInventory(await minecraft.inventory(name));
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The inventory could not be read.');
    } finally {
      setBusy(false);
    }
  }

  async function wipeInventory() {
    if (!wipeTarget) return;
    const name = wipeTarget;
    setBusy(true);
    try {
      const result = await minecraft.wipeInventory(name, true);
      toast.success(result.message || `The inventory of ${name} was cleared.`);
      setWipeTarget(null);
      setInventory(null);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The inventory could not be cleared.');
    } finally {
      setBusy(false);
    }
  }

  async function uploadIcon() {
    if (!iconFile) {
      toast.error('Choose an image first.');
      return;
    }
    await run(() => minecraft.uploadIcon(iconFile), 'The server icon was uploaded. It applies after the next server start.');
    setIconFile(null);
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Minecraft Management</h1>
          <p className="page-description">
            Message of the day, operators, moderation and inventories. The panel talks to the
            running server with vanilla commands, so nothing extra has to be installed.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" onClick={query.reload}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {query.error && <ErrorState error={query.error} onRetry={query.reload} />}

      {query.initialLoading ? (
        <Skeleton height={160} />
      ) : (
        data && (
          <>
            <Card title="Connection" subtitle="The address players use to join.">
              <div className="grid grid-3">
                <div className="stat">
                  <span className="stat-label">
                    <IconServer size={13} />
                    Numeric address
                  </span>
                  <span className="stat-value mono">{data.address}</span>
                  <span className="stat-meta">
                    {data.publicIp ? 'Direct address, no name lookup needed' : 'Set KINGDACTYL_PUBLIC_IP to show it'}
                  </span>
                </div>
                <div className="stat">
                  <span className="stat-label">
                    <IconNetwork size={13} />
                    Hostname
                  </span>
                  <span className="stat-value mono">
                    {data.publicHost}:{data.publicPort}
                  </span>
                  <span className="stat-meta">The allocation itself is unchanged</span>
                </div>
                <div className="stat">
                  <span className="stat-label">
                    <IconShield size={13} />
                    Mute support
                  </span>
                  <span className="stat-value">
                    {data.muteProvider ?? 'not installed'}
                  </span>
                  <span className="stat-meta">
                    {data.muteProvider
                      ? `Mutes run through ${data.muteProvider}`
                      : 'The vanilla server has no mute command, so a mute plugin is needed'}
                  </span>
                </div>
              </div>
            </Card>

            <Card
              title="Message of the day"
              subtitle="Written to server.properties. Paper shows the new text after the next server start."
            >
              <Field label="MOTD" htmlFor="motd" required>
                <input
                  id="motd"
                  className="input"
                  value={motd ?? motdText ?? data?.motd.motd ?? ''}
                  onChange={(event) => {
                    setMotd(null);
                    setMotdText(event.target.value);
                  }}
                  disabled={!editable}
                  maxLength={200}
                />
              </Field>
              <div className="row gap-2" style={{ marginTop: 'var(--sp-3)' }}>
                <Button variant="primary" loading={busy} disabled={!editable} onClick={() => void saveMotd()}>
                  Save MOTD
                </Button>
                {data.liveMotd && (
                  <span className="text-xs text-muted">
                    The running server currently shows: <span className="mono">{data.liveMotd}</span>
                  </span>
                )}
              </div>
            </Card>

            <Card
              title="Operators"
              subtitle="Operator rights are stored with the player's UUID, so they survive a name change."
            >
              {data.ops.length === 0 ? (
                <EmptyState
                  title="No operators"
                  description="Add the owner's Minecraft account to give it operator rights."
                  icon={<IconUsers size={20} />}
                />
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th scope="col">Player</th>
                        <th scope="col">UUID</th>
                        <th scope="col">Level</th>
                        <th scope="col" className="text-right">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.ops.map((entry) => (
                        <tr key={entry.uuid}>
                          <td>{entry.name}</td>
                          <td className="mono text-xs text-muted">{entry.uuid}</td>
                          <td className="text-xs text-muted">{entry.level}</td>
                          <td className="text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={!editable || busy}
                              onClick={() =>
                                void run(() => minecraft.removeOp(entry.name), `Removed operator rights from ${entry.name}.`)
                              }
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

              <div className="row gap-2" style={{ marginTop: 'var(--sp-4)' }}>
                <div className="grow" style={{ maxWidth: 260 }}>
                  <Field label="Add operator" htmlFor="op-name" hint="The player has to have joined the server once.">
                    <input
                      id="op-name"
                      className="input"
                      value={opName}
                      onChange={(event) => setOpName(event.target.value)}
                      disabled={!editable}
                      placeholder="Minecraft name"
                    />
                  </Field>
                </div>
                <Button
                  variant="default"
                  disabled={!editable || busy || opName.trim().length === 0}
                  onClick={() =>
                    void run(async () => {
                      await minecraft.addOp(opName.trim());
                      setOpName('');
                    }, 'Operator rights were added.')
                  }
                >
                  <IconPlus size={14} />
                  Add operator
                </Button>
              </div>
            </Card>

            <Card title="Automatic operator rights" subtitle="Tied to the owner's verified Minecraft UUID.">
              {data.owner ? (
                <>
                  <p className="text-sm text-muted">
                    The owner account is <span className="mono">{data.owner.username}</span>.
                    {data.owner.minecraftUuid ? (
                      <>
                        {' '}Its verified Minecraft UUID is{' '}
                        <span className="mono">{data.owner.minecraftUuid}</span>.
                      </>
                    ) : (
                      ' No Minecraft UUID is linked yet, so no automatic rights are applied.'
                    )}
                  </p>
                  <div className="row gap-2" style={{ marginTop: 'var(--sp-3)' }}>
                    <div className="grow" style={{ maxWidth: 260 }}>
                      <Field label="Minecraft name" htmlFor="auto-op-name">
                        <input
                          id="auto-op-name"
                          className="input"
                          value={autoOpName}
                          onChange={(event) => setAutoOpName(event.target.value)}
                          disabled={!editable}
                          placeholder="Minecraft name"
                        />
                      </Field>
                    </div>
                    <Button
                      variant="default"
                      disabled={!editable || busy}
                      onClick={() =>
                        void run(
                          () =>
                            minecraft.setAutoOp(
                              !data.owner?.autoOp,
                              autoOpName.trim() || data.owner?.minecraftUuid,
                            ),
                          data.owner?.autoOp
                            ? 'Automatic operator rights were turned off.'
                            : 'Automatic operator rights were turned on.',
                        )
                      }
                    >
                      {data.owner.autoOp ? 'Turn off' : 'Turn on'}
                    </Button>
                  </div>
                </>
              ) : (
                <InlineError>No owner account was found.</InlineError>
              )}
            </Card>

            <Card title="Moderation" subtitle="Kick, ban, address ban and mute a player.">
              <div className="grid grid-2">
                <Field label="Player" htmlFor="mod-player" required>
                  <input
                    id="mod-player"
                    className="input"
                    value={player}
                    onChange={(event) => setPlayer(event.target.value)}
                    disabled={!editable}
                    placeholder="Minecraft name"
                  />
                </Field>
                <Field label="Reason" htmlFor="mod-reason">
                  <input
                    id="mod-reason"
                    className="input"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    disabled={!editable}
                  />
                </Field>
              </div>
              <div className="row gap-2 wrap" style={{ marginTop: 'var(--sp-3)' }}>
                <Button
                  variant="default"
                  disabled={!editable || busy || player.trim().length === 0}
                  onClick={() =>
                    void run(
                      () => playersApi.kick(player.trim(), reason.trim()),
                      `${player.trim()} was kicked.`,
                    )
                  }
                >
                  <IconGavel size={14} />
                  Kick
                </Button>
                <Button
                  variant="default"
                  disabled={!editable || busy || player.trim().length === 0}
                  onClick={() =>
                    void run(
                      () => playersApi.ban(player.trim(), reason.trim()),
                      `${player.trim()} was banned.`,
                    )
                  }
                >
                  <IconBan size={14} />
                  Ban
                </Button>
                <Button
                  variant="default"
                  disabled={!editable || busy || player.trim().length === 0}
                  onClick={() =>
                    void run(
                      () => minecraft.mute(player.trim(), reason.trim()),
                      `${player.trim()} was muted.`,
                    )
                  }
                >
                  <IconWarning size={14} />
                  Mute
                </Button>
              </div>

              <div className="row gap-2" style={{ marginTop: 'var(--sp-4)' }}>
                <div className="grow" style={{ maxWidth: 260 }}>
                  <Field label="Address to ban" htmlFor="ip-ban" hint="An IPv4 or IPv6 address.">
                    <input
                      id="ip-ban"
                      className="input mono"
                      value={ip}
                      onChange={(event) => setIp(event.target.value)}
                      disabled={!editable}
                      placeholder="203.0.113.7"
                    />
                  </Field>
                </div>
                <Button
                  variant="default"
                  disabled={!editable || busy || ip.trim().length === 0}
                  onClick={() =>
                    void run(() => minecraft.ipBan(ip.trim(), reason.trim()), `${ip.trim()} was banned.`)
                  }
                >
                  <IconBan size={14} />
                  Ban address
                </Button>
              </div>
            </Card>

            <Card
              title="Inventory"
              subtitle="Read a player's inventory with the vanilla data command, or clear it."
            >
              <div className="row gap-2">
                <Button variant="default" loading={busy} disabled={!editable} onClick={() => void loadInventory()}>
                  <IconSearch size={14} />
                  Read inventory
                </Button>
                <Button
                  variant="danger"
                  disabled={!editable || busy || player.trim().length === 0}
                  onClick={() => setWipeTarget(player.trim())}
                >
                  <IconBroom size={14} />
                  Clear inventory
                </Button>
              </div>

              {inventory && (
                <div style={{ marginTop: 'var(--sp-4)' }}>
                  {inventory.items.length === 0 ? (
                    <p className="text-sm text-muted">
                      The server returned no item data. The player may be offline or the server
                      answered with an error.
                    </p>
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th scope="col">Slot</th>
                            <th scope="col">Item</th>
                            <th scope="col" className="text-right">
                              Count
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {inventory.items.map((item) => (
                            <tr key={`${item.slot}-${item.item}`}>
                              <td className="text-xs text-muted">{item.slot}</td>
                              <td className="mono text-xs">{item.item}</td>
                              <td className="text-right text-xs text-muted">{item.count}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {inventory.raw && (
                    <details style={{ marginTop: 'var(--sp-3)' }}>
                      <summary className="field-label" style={{ cursor: 'pointer' }}>
                        Server reply
                      </summary>
                      <pre className="mono text-xs text-muted" style={{ whiteSpace: 'pre-wrap' }}>
                        {inventory.raw}
                      </pre>
                    </details>
                  )}
                </div>
              )}
            </Card>

            <Card
              title="Server icon"
              subtitle="Written as server-icon.png in the server directory and shown in the server list."
            >
              {data.serverIcon && <Badge tone="success">icon installed</Badge>}
              <div className="row gap-2" style={{ marginTop: 'var(--sp-3)' }}>
                <input
                  type="file"
                  accept="image/png"
                  className="input"
                  onChange={(event) => setIconFile(event.target.files?.[0] ?? null)}
                  disabled={!editable}
                />
                <Button variant="default" disabled={!editable || busy || !iconFile} onClick={() => void uploadIcon()}>
                  <IconUpload size={14} />
                  Upload
                </Button>
                {data.serverIcon && (
                  <Button
                    variant="ghost"
                    disabled={!editable || busy}
                    onClick={() => void run(() => minecraft.removeIcon(), 'The server icon was removed.')}
                  >
                    <IconImage size={14} />
                    Remove
                  </Button>
                )}
              </div>
            </Card>
          </>
        )
      )}

      {wipeTarget && (
        <Modal
          title="Clear the inventory"
          description={`Clear every item in the inventory of ${wipeTarget}?`}
          onClose={() => setWipeTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setWipeTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void wipeInventory()}>
                <IconBroom size={14} />
                Clear inventory
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            This cannot be undone and the items are not returned to the player.
          </p>
        </Modal>
      )}
    </div>
  );
}
