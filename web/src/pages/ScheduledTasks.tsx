import { useEffect, useState } from 'react';
import { tasks as tasksApi, type TaskPayload } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { ScheduledTask, TaskRun, TaskType } from '../lib/types';
import { formatDateTime, formatRelative } from '../lib/format';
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
import { IconClock, IconPlus, IconRefresh, IconTrash, IconWarning } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

const TASK_TYPES: { value: TaskType; label: string; description: string }[] = [
  { value: 'backup', label: 'Backup', description: 'Creates a server backup.' },
  { value: 'command', label: 'Console command', description: 'Runs a Minecraft console command.' },
  { value: 'restart', label: 'Restart', description: 'Restarts the server.' },
  { value: 'announcement', label: 'Announcement', description: 'Sends a message to online players.' },
];

interface FormState {
  name: string;
  type: TaskType;
  schedule: string;
  timezone: string;
  command: string;
  warningMinutes: string;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  name: '',
  type: 'backup',
  schedule: '0 0 4 * *',
  timezone: 'UTC',
  command: '',
  warningMinutes: '',
  enabled: true,
};

export function ScheduledTasksPage() {
  const toast = useToast();
  const { can } = useAuth();

  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ScheduledTask | null>(null);

  const tasksQuery = useAsync(() => tasksApi.list(), []);
  const runsQuery = useAsync(() => tasksApi.runs(), []);

  useEffect(() => {
    if (editing) {
      setForm({
        name: editing.name,
        type: editing.type,
        schedule: editing.schedule,
        timezone: editing.timezone,
        command: editing.command ?? '',
        warningMinutes: editing.warningMinutes.join(', '),
        enabled: editing.enabled,
      });
    } else if (creating) {
      setForm(EMPTY_FORM);
    }
    setFormError(null);
  }, [editing, creating]);

  const tasks = tasksQuery.data?.tasks ?? [];
  const runs = runsQuery.data?.runs ?? [];

  async function save() {
    setFormError(null);
    if (form.name.trim().length === 0) {
      setFormError('A name is required.');
      return;
    }
    if (!/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/.test(form.schedule.trim())) {
      setFormError('The schedule must be a five-field cron expression.');
      return;
    }
    const payload: TaskPayload = {
      name: form.name.trim(),
      type: form.type,
      schedule: form.schedule.trim(),
      timezone: form.timezone.trim() || 'UTC',
      command: form.command.trim() || null,
      warningMinutes: form.warningMinutes
        .split(',')
        .map((part) => Number(part.trim()))
        .filter((value) => Number.isFinite(value) && value > 0),
      enabled: form.enabled,
    };

    setBusy(true);
    try {
      if (editing) {
        await tasksApi.update(editing.id, payload);
        toast.success(`Task “${payload.name}” updated.`);
      } else {
        await tasksApi.create(payload);
        toast.success(`Task “${payload.name}” created.`);
      }
      setEditing(null);
      setCreating(false);
      tasksQuery.reload();
      runsQuery.reload();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The task could not be saved.';
      setFormError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle(task: ScheduledTask) {
    setBusy(true);
    try {
      await tasksApi.update(task.id, { enabled: !task.enabled });
      toast.success(task.enabled ? `Paused “${task.name}”.` : `Resumed “${task.name}”.`);
      tasksQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The task could not be updated.');
    } finally {
      setBusy(false);
    }
  }

  async function remove(task: ScheduledTask) {
    setBusy(true);
    try {
      await tasksApi.remove(task.id);
      toast.success(`Deleted “${task.name}”.`);
      setDeleteTarget(null);
      tasksQuery.reload();
      runsQuery.reload();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The task could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  const needsCommand = form.type === 'command' || form.type === 'announcement';

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Scheduled Tasks</h1>
          <p className="page-description">
            Automate backups, restarts, console commands and announcements with cron schedules.
          </p>
        </div>
        <div className="page-actions">
          <Button
            variant="primary"
            onClick={() => {
              setEditing(null);
              setCreating(true);
            }}
            disabled={!can('tasks:manage')}
          >
            <IconPlus size={14} />
            New task
          </Button>
          <Button variant="ghost" onClick={() => { tasksQuery.reload(); runsQuery.reload(); }}>
            <IconRefresh size={14} />
            Refresh
          </Button>
        </div>
      </div>

      {tasksQuery.error && <ErrorState error={tasksQuery.error} onRetry={tasksQuery.reload} />}

      <Card title="Tasks" flush>
        {tasksQuery.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={140} />
          </div>
        ) : tasks.length === 0 ? (
          <EmptyState
            title="No scheduled tasks"
            description="Create a task to automate recurring server work."
            icon={<IconClock size={20} />}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Type</th>
                  <th scope="col">Schedule</th>
                  <th scope="col">State</th>
                  <th scope="col" className="text-right">
                    Next run
                  </th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => (
                  <tr key={task.id}>
                    <td>
                      <div className="stack" style={{ minWidth: 0 }}>
                        <span className="truncate">{task.name}</span>
                        {task.command && (
                          <span className="text-xs text-muted mono truncate">{task.command}</span>
                        )}
                      </div>
                    </td>
                    <td>
                      <Badge tone={task.enabled ? 'accent' : 'neutral'}>{task.type}</Badge>
                    </td>
                    <td className="mono text-xs">
                      {task.schedule}
                      <span className="text-muted"> · {task.timezone}</span>
                    </td>
                    <td>
                      {task.lastStatus ? (
                        <Badge tone={task.lastStatus === 'success' ? 'success' : task.lastStatus === 'failed' ? 'danger' : 'neutral'}>
                          {task.lastStatus}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted">Never run</span>
                      )}
                      {task.lastMessage && (
                        <div className="text-xs text-muted truncate" title={task.lastMessage}>
                          {task.lastMessage}
                        </div>
                      )}
                    </td>
                    <td className="text-right text-xs text-muted">
                      {task.enabled && task.nextRunAt ? formatRelative(task.nextRunAt) : 'Paused'}
                    </td>
                    <td>
                      <div className="table-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('tasks:manage') || busy}
                          onClick={() => void toggle(task)}
                        >
                          {task.enabled ? 'Pause' : 'Resume'}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={!can('tasks:manage')}
                          onClick={() => {
                            setEditing(task);
                            setCreating(false);
                          }}
                        >
                          Edit
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label={`Delete ${task.name}`}
                          title="Delete"
                          disabled={!can('tasks:manage')}
                          onClick={() => setDeleteTarget(task)}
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

      <Card title="Run history" subtitle="Most recent scheduled executions" flush>
        {runsQuery.error ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <ErrorState error={runsQuery.error} onRetry={runsQuery.reload} />
          </div>
        ) : runsQuery.initialLoading ? (
          <div style={{ padding: 'var(--sp-4)' }}>
            <Skeleton height={120} />
          </div>
        ) : runs.length === 0 ? (
          <EmptyState title="No runs recorded" description="Executions will be listed here once tasks fire." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Task</th>
                  <th scope="col">Status</th>
                  <th scope="col">Started</th>
                  <th scope="col" className="text-right">
                    Finished
                  </th>
                  <th scope="col">Output</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run: TaskRun) => (
                  <tr key={run.id}>
                    <td className="truncate">{run.taskName}</td>
                    <td>
                      <Badge
                        tone={
                          run.status === 'success'
                            ? 'success'
                            : run.status === 'failed'
                              ? 'danger'
                              : 'warning'
                        }
                      >
                        {run.status}
                      </Badge>
                    </td>
                    <td className="text-xs text-muted">{formatDateTime(run.startedAt)}</td>
                    <td className="text-right text-xs text-muted">
                      {run.finishedAt ? formatDateTime(run.finishedAt) : '—'}
                    </td>
                    <td className="text-xs text-muted truncate" style={{ maxWidth: 320 }}>
                      {run.output ?? '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {(creating || editing) && (
        <Modal
          title={editing ? `Edit “${editing.name}”` : 'New scheduled task'}
          description="Schedules use the standard five-field cron syntax."
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          footer={
            <>
              <Button
                variant="ghost"
                onClick={() => {
                  setCreating(false);
                  setEditing(null);
                }}
              >
                Cancel
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void save()}>
                {editing ? 'Save changes' : 'Create task'}
              </Button>
            </>
          }
        >
          {formError && <InlineError>{formError}</InlineError>}

          <Field label="Name" htmlFor="task-name" required>
            <input
              id="task-name"
              className="input"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              placeholder="Nightly backup"
            />
          </Field>

          <Field label="Type" htmlFor="task-type" required>
            <select
              id="task-type"
              className="select"
              value={form.type}
              onChange={(event) => setForm({ ...form, type: event.target.value as TaskType })}
            >
              {TASK_TYPES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label} — {option.description}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="Schedule (cron)"
            htmlFor="task-schedule"
            hint="Minute hour day-of-month month day-of-week"
            required
          >
            <input
              id="task-schedule"
              className="input mono"
              value={form.schedule}
              onChange={(event) => setForm({ ...form, schedule: event.target.value })}
            />
          </Field>

          <Field label="Timezone" htmlFor="task-timezone" hint="IANA timezone the schedule is evaluated in">
            <input
              id="task-timezone"
              className="input"
              value={form.timezone}
              onChange={(event) => setForm({ ...form, timezone: event.target.value })}
            />
          </Field>

          {needsCommand && (
            <Field label="Command or message" htmlFor="task-command" required>
              <input
                id="task-command"
                className="input mono"
                value={form.command}
                onChange={(event) => setForm({ ...form, command: event.target.value })}
                placeholder={form.type === 'announcement' ? 'Server restarts in 5 minutes' : 'say Hello'}
              />
            </Field>
          )}

          <Field
            label="Warning minutes"
            htmlFor="task-warnings"
            hint="Comma separated minutes before execution to notify, e.g. 15, 5, 1"
          >
            <input
              id="task-warnings"
              className="input"
              value={form.warningMinutes}
              onChange={(event) => setForm({ ...form, warningMinutes: event.target.value })}
            />
          </Field>

          <label className="switch" htmlFor="task-enabled">
            <input
              id="task-enabled"
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
            />
            Enabled
          </label>
        </Modal>
      )}

      {deleteTarget && (
        <Modal
          title="Delete task"
          description={`Delete “${deleteTarget.name}”? Its run history is kept.`}
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button variant="danger" loading={busy} onClick={() => void remove(deleteTarget)}>
                <IconTrash size={14} />
                Delete
              </Button>
            </>
          }
        >
          <div className="inline-warning">
            <IconWarning size={14} />
            <span>The task will no longer run automatically.</span>
          </div>
        </Modal>
      )}
    </div>
  );
}
