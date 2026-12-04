import { useCallback, useEffect, useMemo, useState } from 'react';
import { server } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import { useSocket, useSocketEvent } from '../hooks/useSocket';
import type { MetricPoint, PerformanceSnapshot, ServerStatus } from '../lib/types';
import {
  formatBytes,
  formatDuration,
  formatNumber,
  formatPercent,
  formatSigned,
} from '../lib/format';
import { Gauge, LineChart } from '../components/charts';
import {
  Button,
  Card,
  CopyButton,
  ErrorState,
  InlineError,
  Skeleton,
  SkeletonRows,
  StatusDot,
} from '../components/ui';
import {
  IconActivity,
  IconPlay,
  IconRestart,
  IconServer,
  IconStop,
} from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

const STATE_COPY: Record<ServerStatus['state'], { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  online: { label: 'Online', tone: 'success' },
  offline: { label: 'Offline', tone: 'neutral' },
  starting: { label: 'Starting', tone: 'warning' },
  stopping: { label: 'Stopping', tone: 'warning' },
  crashed: { label: 'Crashed', tone: 'danger' },
};

function cpuTone(cpu: number | null): 'good' | 'warn' | 'critical' | 'unknown' {
  if (cpu === null) return 'unknown';
  if (cpu >= 90) return 'critical';
  if (cpu >= 70) return 'warn';
  return 'good';
}

function memTone(ratio: number | null): 'good' | 'warn' | 'critical' | 'unknown' {
  if (ratio === null) return 'unknown';
  if (ratio >= 92) return 'critical';
  if (ratio >= 75) return 'warn';
  return 'good';
}

export function OverviewPage() {
  const toast = useToast();
  const { can } = useAuth();
  const { socket, status: socketStatus } = useSocket();

  const statusQuery = useAsync<ServerStatus>(() => server.status(), []);
  const performanceQuery = useAsync<PerformanceSnapshot>(() => server.performance(), []);
  const metricsQuery = useAsync<{ points: MetricPoint[] }>(
    () => server.metrics('15m'),
    [],
  );

  const [actionBusy, setActionBusy] = useState<'start' | 'stop' | 'restart' | null>(null);
  const [livePoints, setLivePoints] = useState<MetricPoint[]>([]);

  // Live metric samples coming over the socket; seeded from the REST history.
  useSocketEvent<PerformanceSnapshot>(socket, 'metrics', (snapshot) => {
    setLivePoints((previous) => {
      const next = [
        ...previous,
        {
          at: snapshot.at,
          cpuPercent: snapshot.resource.cpuPercent,
          memoryBytes: snapshot.resource.memoryBytes,
          tps: snapshot.tps ? snapshot.tps[0] : null,
          players: snapshot.players ? snapshot.players.online : null,
        },
      ];
      return next.slice(-120);
    });
  });

  useSocketEvent<ServerStatus['state']>(socket, 'server:state', () => {
    statusQuery.reload();
  });

  useEffect(() => {
    if (metricsQuery.data) setLivePoints(metricsQuery.data.points.slice(-120));
  }, [metricsQuery.data]);

  const status = statusQuery.data;
  const performance = performanceQuery.data;
  const resource = performance?.resource ?? null;

  const cpuSeries = useMemo(
    () => [
      {
        id: 'cpu',
        label: 'CPU %',
        color: 'var(--accent)',
        values: livePoints.map((point) => point.cpuPercent),
      },
    ],
    [livePoints],
  );

  const tpsSeries = useMemo(
    () => [
      {
        id: 'tps',
        label: 'TPS',
        color: 'var(--success)',
        values: livePoints.map((point) => point.tps),
      },
    ],
    [livePoints],
  );

  const playerSeries = useMemo(
    () => [
      {
        id: 'players',
        label: 'Players',
        color: 'var(--purple)',
        values: livePoints.map((point) => point.players),
      },
    ],
    [livePoints],
  );

  const runAction = useCallback(
    async (action: 'start' | 'stop' | 'restart') => {
      setActionBusy(action);
      try {
        if (action === 'start') await server.start();
        else if (action === 'stop') await server.stop();
        else await server.restart();
        toast.success(
          action === 'start'
            ? 'Start command accepted.'
            : action === 'stop'
              ? 'Stop command accepted.'
              : 'Restart command accepted.',
        );
        statusQuery.reload();
      } catch (cause) {
        toast.error(cause instanceof Error ? cause.message : 'The command failed.');
      } finally {
        setActionBusy(null);
      }
    },
    [statusQuery, toast],
  );

  const memRatio =
    resource && resource.memoryBytes !== null && resource.memoryLimitBytes
      ? (resource.memoryBytes / resource.memoryLimitBytes) * 100
      : null;

  const diskRatio =
    resource && resource.disk && resource.disk.totalBytes > 0
      ? (resource.disk.usedBytes / resource.disk.totalBytes) * 100
      : null;

  const stateInfo = status ? STATE_COPY[status.state] : null;
  const controllable = can('server:control');

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="page-description">
            Live status and resource usage for the your Minecraft server Minecraft server.
          </p>
        </div>
        <div className="page-actions">
          <span
            className="badge"
            title={
              socketStatus === 'connected'
                ? 'Live socket connected'
                : socketStatus === 'connecting'
                  ? 'Live socket reconnecting'
                  : 'Live socket disconnected'
            }
          >
            <StatusDot
              state={
                socketStatus === 'connected'
                  ? 'online'
                  : socketStatus === 'connecting'
                    ? 'starting'
                    : 'offline'
              }
              pulse={socketStatus === 'connecting'}
            />
            Live
          </span>
        </div>
      </div>

      {statusQuery.error && (
        <InlineError>
          {statusQuery.error.message}
          <div style={{ marginTop: 8 }}>
            <Button size="sm" onClick={statusQuery.reload}>
              Retry
            </Button>
          </div>
        </InlineError>
      )}

      <section className="server-status-card">
        <span className={`server-status-icon ${status?.state ?? 'offline'}`}>
          <IconServer size={22} />
        </span>
        <div className="grow">
          {status ? (
            <>
              <div className="row gap-2">
                <StatusDot state={status.state} pulse={status.state === 'starting' || status.state === 'stopping'} />
                <span className="text-lg" style={{ fontWeight: 600 }}>
                  {stateInfo?.label}
                </span>
                {status.motd && (
                  <span className="text-sm text-muted truncate" title={status.motd}>
                    {status.motd}
                  </span>
                )}
              </div>
              <p className="text-sm text-muted">
                {status.connection.address ??
                  `${status.connection.host}:${status.connection.port}`}
                {status.connection.configured ? ' · operator configured' : ' · auto-detected'}
              </p>
            </>
          ) : statusQuery.initialLoading ? (
            <div className="stack gap-2">
              <Skeleton width={160} height={18} />
              <Skeleton width={240} height={12} />
            </div>
          ) : (
            <p className="text-sm text-muted">Status unavailable.</p>
          )}
        </div>
        <div className="btn-group">
          <Button
            variant="success"
            onClick={() => void runAction('start')}
            disabled={!controllable || actionBusy !== null || status?.state === 'online' || status?.state === 'starting'}
            loading={actionBusy === 'start'}
          >
            <IconPlay size={14} />
            Start
          </Button>
          <Button
            variant="danger"
            onClick={() => void runAction('stop')}
            disabled={!controllable || actionBusy !== null || status?.state === 'offline' || status?.state === 'stopping'}
            loading={actionBusy === 'stop'}
          >
            <IconStop size={14} />
            Stop
          </Button>
          <Button
            onClick={() => void runAction('restart')}
            disabled={!controllable || actionBusy !== null}
            loading={actionBusy === 'restart'}
          >
            <IconRestart size={14} />
            Restart
          </Button>
        </div>
      </section>

      <div className="grid grid-4">
        <StatTile
          label="Players online"
          value={
            status
              ? `${status.playerCount ?? '—'} / ${status.maxPlayers ?? '—'}`
              : null
          }
          meta={
            performance?.players
              ? `${performance.players.joins} joined · ${performance.players.leaves} left in window`
              : 'Player activity unavailable'
          }
          loading={statusQuery.initialLoading}
        />
        <StatTile
          label="Uptime"
          value={status?.uptimeMs !== null && status?.uptimeMs !== undefined ? formatDuration(status.uptimeMs) : null}
          meta={status?.pid ? `Process ${status.pid}` : 'Process not running'}
          loading={statusQuery.initialLoading}
        />
        <StatTile
          label="TPS (1m)"
          value={performance?.tps ? performance.tps[0].toFixed(2) : null}
          meta={
            performance?.tps
              ? `5m ${performance.tps[1].toFixed(2)} · 15m ${performance.tps[2].toFixed(2)}`
              : 'TPS not measurable'
          }
          loading={performanceQuery.initialLoading}
        />
        <StatTile
          label="MSPT"
          value={performance?.mspt !== null && performance?.mspt !== undefined ? formatSigned(performance.mspt) : null}
          meta={performance?.mspt !== null && performance?.mspt !== undefined ? 'Milliseconds per tick' : 'MSPT not measurable'}
          loading={performanceQuery.initialLoading}
        />
      </div>

      <div className="grid grid-2">
        <Card title="Resource usage" subtitle="Minecraft process against its own limits">
          {performanceQuery.error ? (
            <ErrorState error={performanceQuery.error} onRetry={performanceQuery.reload} />
          ) : performanceQuery.initialLoading ? (
            <SkeletonRows rows={4} height={32} />
          ) : (
            <div className="stack gap-5">
              <Gauge
                label="CPU"
                value={resource?.cpuPercent ?? null}
                display={formatPercent(resource?.cpuPercent ?? null)}
                detail="Percent of a single core"
                tone={cpuTone(resource?.cpuPercent ?? null)}
              />
              <Gauge
                label="Memory"
                value={memRatio}
                display={
                  resource?.memoryBytes !== null && resource?.memoryBytes !== undefined
                    ? formatBytes(resource.memoryBytes)
                    : '—'
                }
                detail={
                  resource?.memoryLimitBytes
                    ? `Limit ${formatBytes(resource.memoryLimitBytes)}`
                    : 'No heap limit reported'
                }
                tone={memTone(memRatio)}
              />
              <Gauge
                label="Disk"
                value={diskRatio}
                display={resource?.disk ? formatBytes(resource.disk.usedBytes) : '—'}
                detail={
                  resource?.disk
                    ? `${formatBytes(resource.disk.totalBytes)} total`
                    : 'Disk usage not measurable'
                }
                tone={diskRatio === null ? 'unknown' : diskRatio >= 90 ? 'critical' : diskRatio >= 75 ? 'warn' : 'good'}
              />
              <Gauge
                label="VPS memory"
                value={
                  resource?.hostMemoryUsedBytes !== null &&
                  resource?.hostMemoryUsedBytes !== undefined &&
                  resource?.hostMemoryTotalBytes
                    ? (resource.hostMemoryUsedBytes / resource.hostMemoryTotalBytes) * 100
                    : null
                }
                display={
                  resource?.hostMemoryUsedBytes !== null && resource?.hostMemoryUsedBytes !== undefined
                    ? formatBytes(resource.hostMemoryUsedBytes)
                    : '—'
                }
                detail={
                  resource?.hostMemoryTotalBytes
                    ? `${formatBytes(resource.hostMemoryTotalBytes)} container limit`
                    : 'VPS memory not measurable'
                }
                tone="accent"
              />
            </div>
          )}
        </Card>

        <Card title="Live performance" subtitle="CPU, TPS and player count over the last 15 minutes">
          {metricsQuery.error ? (
            <ErrorState error={metricsQuery.error} onRetry={metricsQuery.reload} />
          ) : metricsQuery.initialLoading ? (
            <Skeleton height={200} radius={8} />
          ) : (
            <div className="stack gap-5">
              <LineChart
                series={cpuSeries}
                ariaLabel="CPU usage of the Minecraft process over time"
                formatValue={(value) => `${value.toFixed(0)}%`}
                max={100}
                min={0}
              />
              <div className="divider" />
              <LineChart
                series={tpsSeries}
                ariaLabel="Ticks per second over time"
                formatValue={(value) => value.toFixed(1)}
              />
              <div className="divider" />
              <LineChart
                series={playerSeries}
                ariaLabel="Players online over time"
                formatValue={(value) => value.toFixed(0)}
              />
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-2">
        <Card title="Server details">
          {statusQuery.initialLoading ? (
            <SkeletonRows rows={6} height={24} />
          ) : status ? (
            <div className="kv-list">
              <DetailRow label="Minecraft version" value={status.minecraftVersion ?? 'Not reported'} />
              <DetailRow label="Server software" value={status.software ?? 'Not reported'} />
              <DetailRow label="Java version" value={status.javaVersion ?? 'Not reported'} />
              <DetailRow label="Version name" value={status.versionName ?? 'Not reported'} />
              <DetailRow label="Process ID" value={status.pid !== null ? String(status.pid) : '—'} />
              <DetailRow
                label="Host load (1/5/15m)"
                value={
                  resource?.loadAverage
                    ? resource.loadAverage.map((value) => value.toFixed(2)).join(' · ')
                    : 'Not measurable'
                }
              />
            </div>
          ) : (
            <ErrorState error={statusQuery.error} onRetry={statusQuery.reload} />
          )}
        </Card>

        <Card title="Connection address" subtitle="What players type to join">
          <div className="stack gap-4">
            <div className="address-row">
              <span className="address-value">
                {status?.connection.address ??
                  `${status?.connection.host ?? '—'}:${status?.connection.port ?? '—'}`}
              </span>
              <CopyButton
                value={
                  status?.connection.address ??
                  `${status?.connection.host ?? ''}:${status?.connection.port ?? ''}`
                }
              />
            </div>
            {status && (
              <div className="kv-list">
                <DetailRow label="Numeric address" value={status.connection.ip ?? '—'} />
                <DetailRow label="Host" value={status.connection.host} />
                <DetailRow label="Port" value={String(status.connection.port)} />
                <DetailRow
                  label="Address source"
                  value={status.connection.configured ? 'Operator configured' : 'Auto-detected'}
                />
                <DetailRow label="Max players" value={formatNumber(status.maxPlayers)} />
              </div>
            )}
          </div>
        </Card>
      </div>

      {performance && (
        <Card title="VPS resources" subtitle="Container measurements, separate from the Minecraft process">
          <div className="grid grid-3">
            <div className="stat">
              <span className="stat-label">
                <IconActivity size={13} />
                VPS memory used
              </span>
              <span className="stat-value sm">
                {resource?.hostMemoryUsedBytes !== null && resource?.hostMemoryUsedBytes !== undefined
                  ? formatBytes(resource.hostMemoryUsedBytes)
                  : 'Unavailable'}
              </span>
              <span className="stat-meta">
                {resource?.hostMemoryTotalBytes
                  ? `of ${formatBytes(resource.hostMemoryTotalBytes)} total`
                  : 'The host does not expose total memory'}
              </span>
            </div>
            <div className="stat">
              <span className="stat-label">Load average</span>
              <span className="stat-value sm">
                {resource?.loadAverage ? resource.loadAverage[0].toFixed(2) : 'Unavailable'}
              </span>
              <span className="stat-meta">
                {resource?.loadAverage
                  ? `5m ${resource.loadAverage[1].toFixed(2)} · 15m ${resource.loadAverage[2].toFixed(2)}`
                  : 'The host does not expose load averages'}
              </span>
            </div>
            <div className="stat">
              <span className="stat-label">Disk usage</span>
              <span className="stat-value sm">
                {resource?.disk ? formatBytes(resource.disk.usedBytes) : 'Unavailable'}
              </span>
              <span className="stat-meta">
                {resource?.disk ? `of ${formatBytes(resource.disk.totalBytes)} allocated; usage shown is the Minecraft directory only` : 'Disk usage is not measurable'}
              </span>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

function StatTile({
  label,
  value,
  meta,
  loading,
}: {
  label: string;
  value: string | null;
  meta?: string;
  loading?: boolean;
}) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {loading ? (
        <Skeleton width="60%" height={26} />
      ) : (
        <span className="stat-value">{value ?? '—'}</span>
      )}
      {meta && <span className="stat-meta">{meta}</span>}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="kv-row">
      <span className="kv-key">{label}</span>
      <span className="kv-value">{value}</span>
    </div>
  );
}
