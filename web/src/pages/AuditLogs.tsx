import { useState } from 'react';
import { audit as auditApi } from '../lib/api';
import { useAsync, useDebounced } from '../hooks/useAsync';
import { formatDateTime } from '../lib/format';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Skeleton,
} from '../components/ui';
import { IconRefresh, IconScroll, IconSearch } from '../components/icons';

const PAGE_SIZE = 25;

export function AuditLogsPage() {
  const [page, setPage] = useState(1);
  const [actor, setActor] = useState('');
  const [action, setAction] = useState('');
  const debouncedActor = useDebounced(actor, 300);
  const debouncedAction = useDebounced(action, 300);

  const query = useAsync(
    () =>
      auditApi.list({
        page,
        pageSize: PAGE_SIZE,
        actor: debouncedActor || undefined,
        action: debouncedAction || undefined,
      }),
    [page, debouncedActor, debouncedAction],
  );

  const entries = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Audit Logs</h1>
          <p className="page-description">
            Every action taken through the panel, recorded by the server.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" onClick={query.reload}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      <Card>
        <div className="grid grid-2" style={{ gap: 'var(--sp-3)' }}>
          <Field label="Actor" htmlFor="audit-actor">
            <div className="search-input">
              <IconSearch size={14} className="search-icon" />
              <input
                id="audit-actor"
                className="input"
                value={actor}
                onChange={(event) => {
                  setActor(event.target.value);
                  setPage(1);
                }}
                placeholder="Filter by username"
              />
            </div>
          </Field>
          <Field label="Action" htmlFor="audit-action">
            <input
              id="audit-action"
              className="input"
              value={action}
              onChange={(event) => {
                setAction(event.target.value);
                setPage(1);
              }}
              placeholder="Filter by action, e.g. server.start"
            />
          </Field>
        </div>
      </Card>

      <Card title="Recorded actions" subtitle={`${total} entries`} flush>
        {query.error ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={query.error} onRetry={query.reload} />
          </div>
        ) : query.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={220} />
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            title="No audit entries"
            description="Actions recorded by the server will be listed here."
            icon={<IconScroll size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Action</th>
                  <th scope="col">Target</th>
                  <th scope="col">IP</th>
                  <th scope="col">Details</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td className="text-xs text-muted whitespace-nowrap">{formatDateTime(entry.at)}</td>
                    <td className="text-sm">{entry.actor}</td>
                    <td>
                      <Badge tone="accent">{entry.action}</Badge>
                    </td>
                    <td className="text-xs text-muted truncate" style={{ maxWidth: 220 }}>
                      {entry.target ?? '—'}
                    </td>
                    <td className="mono text-xs text-muted">{entry.ip ?? '—'}</td>
                    <td className="text-xs text-muted truncate" style={{ maxWidth: 280 }} title={entry.metadata ? JSON.stringify(entry.metadata) : undefined}>
                      {entry.metadata ? JSON.stringify(entry.metadata) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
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
      </Card>
    </div>
  );
}
