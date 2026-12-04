import { useCallback, useEffect, useMemo, useState } from 'react';
import { config as configApi } from '../lib/api';
import { useAsync } from '../hooks/useAsync';
import type { ConfigField, ConfigSaveResult, ConfigSchema } from '../lib/types';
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
    SkeletonRows,
} from '../components/ui';
import { IconCheck, IconRefresh, IconWarning } from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

/**
 * The API exposes configuration files by an opaque id. The descriptor that
 * `GET /api/config/list` returns carries the file path, so the id is derived
 * from the path when the backend does not label it.
 */
function configIdFromPath(path: string): string {
  const normalized = path.replace(/^\/+|\/+$/g, '');
  if (normalized === 'server.properties') return 'server-properties';
  if (normalized === 'bukkit.yml') return 'bukkit';
  if (normalized === 'spigot.yml') return 'spigot';
  if (normalized === 'paper-global.yml' || normalized === 'config/paper-global.yml') return 'paper-global';
  if (
    normalized === 'paper-world-default.yml' ||
    normalized === 'paper-world-defaults.yml' ||
    normalized === 'config/paper-world-defaults.yml'
  ) {
    return 'paper-world-default';
  }
  if (normalized === 'server-icon.png') return 'server-icon';
  const pluginMatch = normalized.match(/^plugins\/([^/]+)\//i);
  if (pluginMatch && pluginMatch[1]) return `plugin-${pluginMatch[1].toLowerCase()}`;
  return normalized.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();
}

function validateField(field: ConfigField, raw: string): string | null {
  const value = raw.trim();
  if (field.type === 'number') {
    if (value === '') return 'A value is required.';
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return 'Enter a number.';
    if (field.min !== undefined && numeric < field.min) return `Minimum is ${field.min}.`;
    if (field.max !== undefined && numeric > field.max) return `Maximum is ${field.max}.`;
  }
  if (field.type === 'enum' && field.options && field.options.length > 0) {
    if (!field.options.includes(value)) return `Must be one of: ${field.options.join(', ')}.`;
  }
  return null;
}

export function ConfigurationPage() {
  const toast = useToast();
  const { can } = useAuth();

  const listQuery = useAsync(() => configApi.list(), []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [original, setOriginal] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saveResult, setSaveResult] = useState<ConfigSaveResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [search, setSearch] = useState('');
  const dirty = Object.keys(values).some(key => values[key] !== original[key]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const files = listQuery.data?.files ?? [];

  useEffect(() => {
    if (selectedId === null && files.length > 0) {
      const first = files[0];
      if (first) setSelectedId(configIdFromPath(first.path));
    }
  }, [files, selectedId]);

  const schemaQuery = useAsync<ConfigSchema>(
    () => configApi.schema(selectedId ?? ''),
    [selectedId],
    selectedId !== null,
  );

  const schema = schemaQuery.data;
  const fields = useMemo(() => schema?.fields ?? [], [schema]);

  const resetValues = useCallback(
    (next: ConfigSchema | null) => {
      if (!next) return;
      const initial: Record<string, string> = {};
      for (const field of next.fields) {
        initial[field.key] = typeof field.value === 'boolean' ? String(field.value) : String(field.value);
      }
      setValues(initial);
      setOriginal(initial);
      setErrors({});
      setSaveResult(null);
    },
    [],
  );

  useEffect(() => {
    resetValues(schema ?? null);
  }, [schema, resetValues]);

  const visibleFields = useMemo(
    () => fields.filter((field) => (showAdvanced || !field.advanced || !!search) && `${field.key} ${field.label} ${field.description ?? ''}`.toLowerCase().includes(search.toLowerCase())),
    [fields, showAdvanced, search],
  );

  const advancedCount = fields.filter((field) => field.advanced).length;

  function setValue(key: string, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => {
      if (!previous[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }

  async function handleSave() {
    if (!selectedId || !schema) return;
    const nextErrors: Record<string, string> = {};
    for (const field of fields) {
      const message = validateField(field, values[field.key] ?? '');
      if (message) nextErrors[field.key] = message;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      toast.error('Fix the highlighted fields before saving.');
      return;
    }

    // Only the values that actually changed are sent, so a save never
    // rewrites untouched entries or writes placeholder fields.
    const changed: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      if (original[key] !== value) changed[key] = value;
    }
    if (Object.keys(changed).length === 0) {
      toast.info('Nothing was changed.');
      return;
    }

    setSaving(true);
    try {
      const result = await configApi.save(selectedId, changed);
      setSaveResult(result);
      listQuery.reload();
      // The saved values become the new baseline, so a second save only
      // sends what changed after this one.
      setOriginal((previous) => ({ ...previous, ...changed }));
      setValues((previous) => ({ ...previous, ...changed }));
      if (!result.changed) {
        toast.info('Nothing was changed.');
        return;
      }
      toast.success(
        result.restartRequired
          ? 'Configuration saved. A server restart is required.'
          : 'Configuration saved.',
      );
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'The configuration could not be saved.';
      toast.error(message);
      setErrors({ __form: message });
    } finally {
      setSaving(false);
    }
  }

  const writable = can('config:write');

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Configuration</h1>
          <p className="page-description">
            Edit server configuration through validated forms. Changes are backed up automatically.
          </p>
        </div>
        <div className="page-actions">
          <Button variant="ghost" onClick={() => schemaQuery.reload()} disabled={!selectedId}>
            <IconRefresh size={14} />
            Reload
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            loading={saving}
            disabled={!writable || !schema || !dirty || fields.length === 0}
          >
            <IconCheck size={14} />
            Save changes
          </Button>
        </div>
      </div>

      {listQuery.error && <ErrorState error={listQuery.error} onRetry={listQuery.reload} />}

      <input className="input" aria-label="Search configuration" placeholder="Search settings by name or description…" value={search} onChange={event => setSearch(event.target.value)} />
      <div className="split-wide">
        <Card title="Configuration files" flush className="sticky-col">
          {listQuery.initialLoading ? (
            <div style={{ padding: 'var(--sp-4)' }}>
              <SkeletonRows rows={5} />
            </div>
          ) : files.length === 0 ? (
            <EmptyState title="No configuration files" description="The server does not expose any editable configuration." />
          ) : (
            <nav className="list-nav" aria-label="Configuration files">
              {files.map((file) => {
                const id = configIdFromPath(file.path);
                return (
                  <button
                    key={file.path}
                    type="button"
                    className={`list-nav-item${selectedId === id ? ' active' : ''}`}
                    onClick={() => { if (!dirty || window.confirm('Discard unsaved changes?')) setSelectedId(id); }}
                    aria-current={selectedId === id ? 'true' : undefined}
                  >
                    <span className="stack grow" style={{ minWidth: 0 }}>
                      <span className="truncate">{file.label}</span>
                      <span className="text-xs text-muted truncate mono">{file.path}</span>
                    </span>
                    {file.restartRequired && <Badge tone="warning">Restart required</Badge>}
                  </button>
                );
              })}
            </nav>
          )}
        </Card>

        <div className="stack gap-4">
          {schemaQuery.error && (
            <Card>
              <ErrorState error={schemaQuery.error} onRetry={schemaQuery.reload} />
            </Card>
          )}

          {schema && (
            <>
              <Card
                title={schema.descriptor.label}
                subtitle={schema.descriptor.description || schema.descriptor.path}
                actions={
                  dirty ? <Badge tone="warning">Unsaved changes</Badge> : schema.descriptor.restartRequired ? <Badge tone="warning">Restart required</Badge> : undefined
                }
              >
                <div className="stack gap-4">
                  {errors.__form && <InlineError>{errors.__form}</InlineError>}

                  {saveResult && (
                    <InlineSuccess>
                      Saved {saveResult.path}. Backup written to{' '}
                      <span className="mono">{saveResult.backupPath}</span>.
                      {saveResult.restartRequired && ' A server restart is required for this change to apply.'}
                      {saveResult.warnings.length > 0 && (
                        <ul className="stack gap-1" style={{ marginTop: 8 }}>
                          {saveResult.warnings.map((warning) => (
                            <li key={warning} className="row gap-2">
                              <IconWarning size={13} />
                              {warning}
                            </li>
                          ))}
                        </ul>
                      )}
                    </InlineSuccess>
                  )}

                  {fields.length === 0 ? (
                    <EmptyState
                      title="This file has no editable fields"
                      description="The server did not expose any configurable values for this file."
                    />
                  ) : (
                    <>
                      {visibleFields.map((field) => (
                        <ConfigFieldRow
                          key={field.key}
                          field={field}
                          value={values[field.key] ?? ''}
                          error={errors[field.key] ?? null}
                          disabled={!writable}
                          onChange={(value) => setValue(field.key, value)}
                        />
                      ))}

                      {advancedCount > 0 && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setShowAdvanced((value) => !value)}
                          aria-expanded={showAdvanced}
                        >
                          {showAdvanced
                            ? 'Hide advanced settings'
                            : `Show ${advancedCount} advanced setting${advancedCount === 1 ? '' : 's'}`}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </Card>

              <Card title="Configuration backups" subtitle="Automatic backups written before each save" flush>
                <ConfigBackupsPanel />
              </Card>
            </>
          )}

          {!schema && !schemaQuery.initialLoading && !schemaQuery.error && (
            <Card>
              <EmptyState
                title="Select a configuration file"
                description="Choose one of the configuration files to edit its values."
              />
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

function ConfigFieldRow({
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  field: ConfigField;
  value: string;
  error: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = `config-${field.key.replace(/[^a-zA-Z0-9]/g, '-')}`;

  if (field.type === 'boolean') {
    return (
      <div className="field">
        <label className="switch" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === 'true'}
            disabled={disabled}
            onChange={(event) => onChange(String(event.target.checked))}
          />
          <span className="field-label" style={{ marginBottom: 0 }}>
            {field.label}
            {field.restartRequired && <Badge tone="warning">Restart</Badge>}
          </span>
        </label>
        {field.description && <span className="field-hint">{field.description}</span>}
      </div>
    );
  }

  if (field.type === 'enum' && field.options && field.options.length > 0) {
    return (
      <Field
        label={field.label}
        htmlFor={id}
        hint={field.description}
        error={error}
        required={field.restartRequired}
      >
        <select
          id={id}
          className={`select${error ? ' invalid' : ''}`}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        >
          {field.options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </Field>
    );
  }

  if (field.type === 'text') {
    return (
      <Field label={field.label} htmlFor={id} hint={field.description} error={error}>
        <textarea
          id={id}
          className={`textarea${error ? ' invalid' : ''}`}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    );
  }

  return (
    <Field
      label={field.label}
      htmlFor={id}
      hint={field.description}
      error={error}
      required={field.restartRequired}
    >
      <input
        id={id}
        className={`input${error ? ' invalid' : ''}`}
        type={field.type === 'number' ? 'number' : 'text'}
        value={value}
        min={field.min}
        max={field.max}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function ConfigBackupsPanel() {
  const query = useAsync(() => configApi.backups(), []);
  const backups = query.data?.backups ?? [];

  if (query.initialLoading) {
    return (
      <div style={{ padding: 'var(--sp-4)' }}>
        <SkeletonRows rows={3} />
      </div>
    );
  }

  if (query.error) {
    return (
      <div style={{ padding: 'var(--sp-4)' }}>
        <ErrorState error={query.error} onRetry={query.reload} />
      </div>
    );
  }

  if (backups.length === 0) {
    return (
      <EmptyState
        title="No backups yet"
        description="A backup is written the first time you save a configuration file."
      />
    );
  }

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Backup file</th>
            <th scope="col" className="text-right">
              Created
            </th>
          </tr>
        </thead>
        <tbody>
          {backups.map((backup) => (
            <tr key={backup.path}>
              <td className="mono text-xs truncate">{backup.path}</td>
              <td className="text-right text-xs text-muted">{formatDateTime(backup.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
