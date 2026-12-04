import { network as networkApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import { formatDateTime } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  CopyButton,
  EmptyState,
  ErrorState,
  Skeleton,
} from '../components/ui';
import { IconLink, IconNetwork, IconRefresh } from '../components/icons';

export function NetworkPage() {
  const query = useAsync(() => networkApi.info(), []);
  const info = query.data;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Network</h1>
          <p className="page-description">
            Connection addresses, listening ports and outbound marketplace reachability.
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
        <div className="grid grid-2">
          <Card title="Minecraft address">
            <Skeleton height={90} />
          </Card>
          <Card title="Panel address">
            <Skeleton height={90} />
          </Card>
        </div>
      ) : (
        <div className="grid grid-2">
          <Card title="Minecraft address" subtitle="The address players connect to">
            <div className="stack gap-4">
              <div className="address-row">
                <span className="address-value">
                  {info
                    ? (info.minecraft.address ?? `${info.minecraft.host}:${info.minecraft.port}`)
                    : '—'}
                </span>
                {info && (
                  <CopyButton
                    value={
                      info.minecraft.address ?? `${info.minecraft.host}:${info.minecraft.port}`
                    }
                  />
                )}
              </div>
              {info && (
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="kv-key">Numeric address</span>
                    <span className="kv-value mono">{info.minecraft.ip ?? '—'}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">Hostname</span>
                    <span className="kv-value mono">
                      {info.minecraft.host}:{info.minecraft.port}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">Reachability</span>
                    <span className="kv-value">
                      <Badge tone={info.minecraft.reachable ? 'success' : 'danger'}>
                        {info.minecraft.reachable ? 'Reachable' : 'Not reachable'}
                      </Badge>
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-key">Last checked</span>
                    <span className="kv-value text-xs">{formatDateTime(info.minecraft.checkedAt)}</span>
                  </div>
                </div>
              )}
            </div>
          </Card>

          <Card title="Panel address" subtitle="Where this panel is served from">
            {info?.panel ? (
              <div className="stack gap-4">
                <div className="address-row">
                  <span className="address-value">{info.panel.url}</span>
                  <CopyButton value={info.panel.url} />
                </div>
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="kv-key">Transport</span>
                    <span className="kv-value">
                      <Badge tone={info.panel.secure ? 'success' : 'warning'}>
                        {info.panel.secure ? 'HTTPS' : 'HTTP'}
                      </Badge>
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <EmptyState
                title="Panel URL not reported"
                description="The backend did not expose a public address for the panel."
              />
            )}
          </Card>
        </div>
      )}

      <Card title="Marketplace reachability" subtitle="Outbound connectivity used to install plugins">
        {query.initialLoading ? (
          <Skeleton height={70} />
        ) : info ? (
          <div className="grid grid-2">
            <Reachability label="Modrinth" reachable={info.marketplace.modrinth} />
            <Reachability label="CurseForge" reachable={info.marketplace.curseforge} />
          </div>
        ) : (
          <EmptyState title="Unavailable" description="Marketplace reachability could not be determined." />
        )}
      </Card>

      <Card title="Listening ports" subtitle="Sockets the server process has open" flush>
        {query.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={120} />
          </div>
        ) : !info || info.listeners.length === 0 ? (
          <EmptyState
            title="No listeners reported"
            description="The backend cannot enumerate listening sockets on this host."
            icon={<IconNetwork size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Port</th>
                  <th scope="col">Protocol</th>
                  <th scope="col">Address</th>
                </tr>
              </thead>
              <tbody>
                {info.listeners.map((listener) => (
                  <tr key={`${listener.port}-${listener.protocol}-${listener.address}`}>
                    <td className="mono text-xs">{listener.port}</td>
                    <td>
                      <Badge tone="neutral">{listener.protocol.toUpperCase()}</Badge>
                    </td>
                    <td className="mono text-xs">{listener.address}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function Reachability({ label, reachable }: { label: string; reachable: boolean }) {
  return (
    <div className="row between gap-3" style={{ padding: 'var(--sp-3) var(--sp-4)', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
      <div className="row gap-3">
        <IconLink size={16} className="text-muted" />
        <span>{label}</span>
      </div>
      <Badge tone={reachable ? 'success' : 'danger'}>
        {reachable ? 'Reachable' : 'Unreachable'}
      </Badge>
    </div>
  );
}
