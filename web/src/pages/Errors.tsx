import { useEffect, useState } from 'react';

type Diagnostic = {
  id: string;
  title: string;
  count: number;
  lastAt: number;
  severity: string;
  resolved: boolean;
  trace: string;
  context: string;
};

export function ErrorsPage() {
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Diagnostic[]>([]),
    [problem, setProblem] = useState('');

  async function load() {
    setLoading(true);
    setProblem('');
    try {
      const r = await fetch('/api/errors', { credentials: 'include' });
      if (!r.ok) throw Error('You do not have access to diagnostics.');
      const d = await r.json();
      setErrors(d.errors);
      await fetch('/api/errors/read', { method: 'POST', credentials: 'include' });
    } catch (e) {
      setProblem(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="page">
      <h1>Errors</h1>
      <p>
        Local reports work without AI. Shared reports are redacted; inspect them before sharing.
      </p>
      <button onClick={() => void load()}>Refresh</button>
      {problem && <p role="alert">{problem}</p>}
      {loading && <p role="status">Loading diagnostics…</p>}
      {!loading && !problem && !errors.length && <p>No captured errors.</p>}
      {errors.map((e) => (
        <details key={e.id}>
          <summary>
            {e.severity}: {e.title} · {e.count} occurrences {e.resolved ? '· resolved' : ''}
          </summary>
          <p>{new Date(e.lastAt).toLocaleString()}</p>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{e.trace}</pre>
          <pre>{e.context}</pre>
          <p>
            Cause not verified. Check the first exception and the documented Java, Minecraft and
            plugin requirements.
          </p>
          <a href="https://docs.papermc.io/paper/troubleshooting/" target="_blank" rel="noreferrer">
            Paper troubleshooting
          </a>
          <p>
            {['html', 'txt', 'json'].map((f) => (
              <a
                key={f}
                href={`/api/errors/${e.id}/report?format=${f}`}
                target="_blank"
                rel="noreferrer"
                style={{ marginRight: 12 }}
              >
                Open {f.toUpperCase()} report
              </a>
            ))}
          </p>
          <button
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('kingdactyl:analyze-error', { detail: JSON.stringify(e) }),
              )
            }
          >
            Analyze with Kingdactyl AI
          </button>
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(e.trace)
                .catch(() => setProblem('Clipboard unavailable.'))
            }
          >
            Copy error
          </button>
          <button
            onClick={() =>
              void navigator.clipboard
                .writeText(JSON.stringify(e, null, 2))
                .catch(() => setProblem('Clipboard unavailable.'))
            }
          >
            Copy report
          </button>
          <button
            onClick={() =>
              void fetch(`/api/errors/${e.id}/resolve`, { method: 'POST', credentials: 'include' })
                .then((r) => {
                  if (!r.ok) throw Error('Permission denied.');
                  return load();
                })
                .catch((e) => setProblem(String(e)))
            }
          >
            Mark resolved
          </button>
        </details>
      ))}
    </div>
  );
}
