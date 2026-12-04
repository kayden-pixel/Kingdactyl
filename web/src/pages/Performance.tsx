import { useCallback, useEffect, useMemo, useState } from 'react';
import { server } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import { useSocket, useSocketEvent } from '../hooks/useSocket';
import type { MetricPoint, PerformanceSnapshot } from '../lib/types';
import { formatBytes, formatPercent, formatSigned } from '../lib/format';
import { LineChart } from '../components/charts';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  InlineInfo,
  Skeleton,
  SkeletonRows,
} from '../components/ui';
import { IconRefresh } from '../components/icons';

const RANGES = ['5m', '15m', '1h', '24h'] as const;
type Range = (typeof RANGES)[number];

export function PerformancePage() {
  const { socket } = useSocket();
  const [range, setRange] = useState<Range>('15m');
  const [live, setLive] = useState<PerformanceSnapshot | null>(null);
  const [livePoints, setLivePoints] = useState<MetricPoint[]>([]);

  const metricsQuery = useAsync(() => server.metrics(range), [range]);
  const performanceQuery = useAsync(() => server.performance(), []);

  useSocketEvent<PerformanceSnapshot>(socket, 'metrics', (snapshot) => {
    setLive(snapshot);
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
      return next.slice(-180);
    });
  });

  useEffect(() => {
    if (metricsQuery.data) setLivePoints(metricsQuery.data.points.slice(-180));
  }, [metricsQuery.data]);

  const snapshot = live ?? performanceQuery.data;
  const resource = snapshot?.resource ?? null;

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

  const memorySeries = useMemo(
    () => [
      {
        id: 'memory',
        label: 'Minecraft heap',
        color: 'var(--purple)',
        values: livePoints.map((point) => point.memoryBytes),
      },
    ],
    [livePoints],
  );

  const refresh = useCallback(() => {
    metricsQuery.reload();
    performanceQuery.reload();
  }, [metricsQuery, performanceQuery]);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Performance</h1>
          <p className="page-description">
            Process and host metrics. The Minecraft process figures are measured separately from
            the whole host.
          </p>
        </div>
        <div className="page-actions">
          <div className="chip-row" role="group" aria-label="Metric range">
            {RANGES.map((option) => (
              <button
                key={option}
                type="button"
                className={`chip${range === option ? ' active' : ''}`}
                onClick={() => setRange(option)}
                aria-pressed={range === option}
              >
                {option}
              </button>
            ))}
          </div>
          <Button variant="ghost" onClick={refresh}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {performanceQuery.error && (
        <ErrorState error={performanceQuery.error} onRetry={performanceQuery.reload} />
      )}

      <div className="grid grid-4">
        <MetricTile
          label="Minecraft CPU"
          value={formatPercent(resource?.cpuPercent ?? null)}
          meta="Percent of one core, process only"
          loading={performanceQuery.initialLoading && !snapshot}
        />
        <MetricTile
          label="Minecraft memory"
          value={
            resource?.memoryBytes !== null && resource?.memoryBytes !== undefined
              ? formatBytes(resource.memoryBytes)
              : 'Unavailable'
          }
          meta={
            resource?.memoryLimitBytes
              ? `Heap limit ${formatBytes(resource.memoryLimitBytes)}`
              : 'No heap limit reported'
          }
          loading={performanceQuery.initialLoading && !snapshot}
        />
        <MetricTile
          label="Host memory"
          value={
            resource?.hostMemoryUsedBytes !== null && resource?.hostMemoryUsedBytes !== undefined
              ? formatBytes(resource.hostMemoryUsedBytes)
              : 'Unavailable'
          }
          meta={
            resource?.hostMemoryTotalBytes
              ? `of ${formatBytes(resource.hostMemoryTotalBytes)} on the host`
              : 'The host does not expose total memory'
          }
          loading={performanceQuery.initialLoading && !snapshot}
        />
        <MetricTile
          label="TPS / MSPT"
          value={snapshot?.tps ? `${snapshot.tps[0].toFixed(2)} / ${formatSigned(snapshot.mspt)}` : 'Unavailable'}
          meta={
            snapshot?.tps
              ? `5m ${snapshot.tps[1].toFixed(2)} · 15m ${snapshot.tps[2].toFixed(2)}`
              : 'TPS is not measurable while the server is offline'
          }
          loading={performanceQuery.initialLoading && !snapshot}
        />
      </div>

      <div className="grid grid-2">
        <Card title="Minecraft CPU" subtitle={`Process usage over the last ${range}`}>
          {metricsQuery.error ? (
            <ErrorState error={metricsQuery.error} onRetry={metricsQuery.reload} />
          ) : metricsQuery.initialLoading ? (
            <Skeleton height={220} radius={8} />
          ) : (
            <LineChart
              series={cpuSeries}
              ariaLabel="CPU percentage of the Minecraft process over time"
              formatValue={(value) => `${value.toFixed(0)}%`}
              min={0}
              max={100}
            />
          )}
        </Card>

        <Card title="Ticks per second" subtitle={`Server tick rate over the last ${range}`}>
          {metricsQuery.error ? (
            <ErrorState error={metricsQuery.error} onRetry={metricsQuery.reload} />
          ) : metricsQuery.initialLoading ? (
            <Skeleton height={220} radius={8} />
          ) : (
            <LineChart
              series={tpsSeries}
              ariaLabel="Ticks per second over time"
              formatValue={(value) => value.toFixed(1)}
            />
          )}
        </Card>
      </div>

      <Card title="Memory usage" subtitle="Resident memory of the Minecraft JVM">
        {metricsQuery.initialLoading ? (
          <Skeleton height={220} radius={8} />
        ) : (
          <LineChart
            series={memorySeries}
            ariaLabel="Minecraft process memory over time"
            formatValue={(value) => formatBytes(value)}
          />
        )}
      </Card>

      <div className="grid grid-2">
        <Card title="Process vs host">
          <div className="kv-list">
            <Row
              label="Minecraft CPU"
              value={formatPercent(resource?.cpuPercent ?? null)}
            />
            <Row
              label="Minecraft memory"
              value={
                resource?.memoryBytes !== null && resource?.memoryBytes !== undefined
                  ? formatBytes(resource.memoryBytes)
                  : 'Unavailable'
              }
            />
            <Row
              label="Host memory used"
              value={
                resource?.hostMemoryUsedBytes !== null && resource?.hostMemoryUsedBytes !== undefined
                  ? formatBytes(resource.hostMemoryUsedBytes)
                  : 'Unavailable'
              }
            />
            <Row
              label="Host load average"
              value={
                resource?.loadAverage
                  ? resource.loadAverage.map((value) => value.toFixed(2)).join(' / ')
                  : 'Unavailable'
              }
            />
            <Row
              label="Disk (server directory)"
              value={resource?.disk ? formatBytes(resource.disk.usedBytes) : 'Unavailable'}
            />
          </div>
          <div style={{ marginTop: 'var(--sp-3)' }}>
            <InlineInfo>
              Host-level figures cover the whole machine. The Minecraft process figures are scoped to
              the server JVM only.
            </InlineInfo>
          </div>
        </Card>

        <Card title="Tick and player activity" subtitle="Player joins and leaves in the sampling window">
          {snapshot?.players ? (
            <div className="kv-list">
              <Row label="Players online" value={String(snapshot.players.online ?? '—')} />
              <Row label="Joins in window" value={String(snapshot.players.joins)} />
              <Row label="Leaves in window" value={String(snapshot.players.leaves)} />
              <Row label="TPS (1m / 5m / 15m)" value={
                snapshot.tps
                  ? `${snapshot.tps[0].toFixed(2)} / ${snapshot.tps[1].toFixed(2)} / ${snapshot.tps[2].toFixed(2)}`
                  : 'Unavailable'
              } />
              <Row label="MSPT" value={formatSigned(snapshot.mspt)} />
            </div>
          ) : performanceQuery.initialLoading ? (
            <SkeletonRows rows={5} height={26} />
          ) : (
            <EmptyState
              title="No activity data"
              description="Player activity is reported while the server is running."
            />
          )}
        </Card>
      </div>
    </div>
  );
}

function MetricTile({
  label,
  value,
  meta,
  loading,
}: {
  label: string;
  value: string;
  meta: string;
  loading?: boolean;
}) {
  return (
    <div className="stat">
      <span className="stat-label">{label}</span>
      {loading ? <Skeleton width="70%" height={24} /> : <span className="stat-value sm">{value}</span>}
      <span className="stat-meta">{meta}</span>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="kv-row">
      <span className="kv-key">{label}</span>
      <span className="kv-value">{value}</span>
    </div>
  );
}
