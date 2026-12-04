import { useEffect, useState } from 'react';
export function AIConfiguration() {
  const [knowledge, setKnowledge] = useState('');
  const [provider, setProvider] = useState('ollama'),
    [model, setModel] = useState(''),
    [key, setKey] = useState(''),
    [timeout, setTimeoutValue] = useState(30),
    [budget, setBudget] = useState(1024),
    [daily, setDaily] = useState(20000),
    [models, setModels] = useState<string[]>([]),
    [message, setMessage] = useState('');
  async function call(path: string, method = 'POST', body?: unknown) {
    const r = await fetch('/api/ai/' + path, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.message ?? d.detail ?? d.error ?? 'Request failed');
    return d;
  }
  useEffect(() => {
    let alive = true;
    void call('config', 'GET')
      .then((c) => {
        if (!alive || !c.provider) return;
        setProvider(c.provider);
        setModel(c.model);
        setTimeoutValue(c.timeout);
        setBudget(c.budget);
        setDaily(c.daily_limit);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  async function save() {
    try {
      await call('config', 'PUT', { provider, key, model, timeout, budget, daily_limit: daily });
      setKey('');
      setMessage(
        'Saved encrypted credentials. Key field cleared; enter the key again to replace configuration.',
      );
    } catch (e) {
      setMessage(String(e));
    }
  }
  return (
    <details className="card" style={{ padding: 18 }}>
      <summary>AI Configuration</summary>
      <p>
        Optional, per-account AI. The Python service must be configured on loopback first. Catalog
        discovery does not verify paid model access.
      </p>
      <label>
        Provider{' '}
        <select value={provider} onChange={(e) => setProvider(e.target.value)}>
          <option value="ollama">Ollama</option>
          <option value="openai">OpenAI API</option>
          <option value="gemini">Google Gemini</option>
          <option value="custom">
            Custom OpenAI-compatible (server-configured HTTPS endpoint)
          </option>
          <option disabled>ChatGPT / Codex — OAuth client registration required</option>
          <option disabled>Anthropic — adapter not implemented</option>
          <option value="grok">xAI Grok</option>
          <option value="minimax">MiniMax</option>
          <option value="openrouter">OpenRouter</option>
        </select>
      </label>
      <p>
        <label>
          API key{' '}
          <input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          Default model{' '}
          <input list="ai-models" value={model} onChange={(e) => setModel(e.target.value)} />
        </label>
        <datalist id="ai-models">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </p>
      <label>
        Timeout seconds{' '}
        <input
          type="number"
          min={5}
          max={120}
          value={timeout}
          onChange={(e) => setTimeoutValue(Number(e.target.value))}
        />
      </label>
      <label>
        Output token cap{' '}
        <input
          type="number"
          min={64}
          max={4096}
          value={budget}
          onChange={(e) => setBudget(Number(e.target.value))}
        />
      </label>
      <label>
        Daily conservative budget{' '}
        <input
          type="number"
          min={1024}
          max={100000}
          value={daily}
          onChange={(e) => setDaily(Number(e.target.value))}
        />
      </label>
      <p>
        <button onClick={() => void save()}>Save credentials and settings</button>
        <button
          onClick={() =>
            void call('models')
              .then((d) => {
                setModels(d.models ?? []);
                setMessage(
                  'Provider responded. Model catalog loaded; run an explicit chat to verify inference access.',
                );
              })
              .catch((e) => setMessage(String(e)))
          }
        >
          Test connection / refresh models
        </button>
        <button
          onClick={() =>
            void call('config', 'DELETE')
              .then(() => setMessage('Credentials removed.'))
              .catch((e) => setMessage(String(e)))
          }
        >
          Disconnect
        </button>
      </p>
      <details>
        <summary>Local knowledge and conversations</summary>
        <button
          onClick={() =>
            void call('knowledge', 'GET')
              .then((d) => setKnowledge(JSON.stringify(d.knowledge, null, 2).slice(0, 50000)))
              .catch((e) => setMessage(String(e)))
          }
        >
          Inspect my verified knowledge
        </button>
        <button
          onClick={() =>
            void call('preferences', 'PUT', { knowledge_enabled: false })
              .then(() => setMessage('Local knowledge retrieval disabled. Saved facts preserved.'))
              .catch((e) => setMessage(String(e)))
          }
        >
          Disable knowledge retrieval
        </button>
        <button
          onClick={() =>
            void call('preferences', 'PUT', { knowledge_enabled: true })
              .then(() => setMessage('Local knowledge retrieval enabled.'))
              .catch((e) => setMessage(String(e)))
          }
        >
          Enable knowledge retrieval
        </button>
        {knowledge && (
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{knowledge}</pre>
        )}
        <p>
          Only explicitly verified facts are remembered. Provider output is not automatically added
          as knowledge.
        </p>
        <button
          onClick={() =>
            void call('knowledge', 'GET')
              .then((d) => {
                const b = new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(b);
                a.download = 'kingdactyl-ai-private-export.json';
                a.click();
                URL.revokeObjectURL(a.href);
              })
              .catch((e) => setMessage(String(e)))
          }
        >
          Export my data
        </button>
        <button
          onClick={() => {
            if (window.confirm('Clear your AI knowledge and conversation history?'))
              void call('knowledge', 'DELETE')
                .then(() => setMessage('Local AI data cleared.'))
                .catch((e) => setMessage(String(e)));
          }}
        >
          Clear my data
        </button>
      </details>
      <p role="status">{message}</p>
    </details>
  );
}
