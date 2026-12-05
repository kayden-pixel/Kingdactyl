import { useEffect, useState } from 'react';

export function DiscordConfiguration() {
  const [token, setToken] = useState(''),
    [bridge, setBridge] = useState('');
  const [guild, setGuild] = useState(''),
    [channel, setChannel] = useState('');
  const [moderation, setModeration] = useState(false),
    [timeouts, setTimeouts] = useState(false);
  const [words, setWords] = useState(''),
    [roles, setRoles] = useState('');
  const [status, setStatus] = useState(''),
    [busy, setBusy] = useState(false);
  async function request(path: string, method = 'GET', body?: unknown) {
    const response = await fetch('/api/discord/' + path, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error ?? 'Discord request failed');
    return data;
  }
  useEffect(() => {
    let mounted = true;
    void request('config')
      .then((c) => {
        if (!mounted) return;
        setGuild(c.guild);
        setChannel(c.channel);
        setModeration(c.moderation);
        setTimeouts(c.timeouts);
        setWords(c.blockedWords);
        setRoles(c.exemptRoles);
      })
      .catch(() => undefined);
    return () => {
      mounted = false;
    };
  }, []);
  async function save() {
    setBusy(true);
    try {
      const data = await request('config', 'PUT', {
        token,
        bridgeToken: bridge,
        guild,
        channel,
        moderation,
        timeouts,
        blockedWords: words,
        exemptRoles: roles,
      });
      setToken('');
      setBridge('');
      setStatus(
        data.connected
          ? 'Saved. Discord connected.'
          : 'Saved. Discord is offline; check connection status and Gateway intents.',
      );
    } catch (error) {
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="card" style={{ padding: 18 }}>
      <summary>Discord integration</summary>
      <ol>
        <li>Create your own bot in the Discord Developer Portal. Enable Message Content intent.</li>
        <li>
          Invite it with View Channel and Send Messages. Add Moderate Members only if enabling
          timeouts. Administrator is unnecessary.
        </li>
        <li>
          Enter the guild and chat channel IDs. Configure the same private bridge token in the
          Minecraft plugin.
        </li>
      </ol>
      <p>
        Discord content is relayed locally. AI moderation and console streaming are unavailable.
        Local moderation does not contact AI providers.
      </p>
      <p>
        <label>
          Bot token (blank keeps saved token){' '}
          <input
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          Bridge token (32+ characters; blank keeps saved token){' '}
          <input
            type="password"
            autoComplete="off"
            value={bridge}
            onChange={(e) => setBridge(e.target.value)}
          />
        </label>
      </p>
      <p>
        <label>
          Guild ID <input value={guild} onChange={(e) => setGuild(e.target.value)} />
        </label>
      </p>
      <p>
        <label>
          Chat channel ID <input value={channel} onChange={(e) => setChannel(e.target.value)} />
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            checked={moderation}
            onChange={(e) => setModeration(e.target.checked)}
          />{' '}
          Enable local moderation warnings
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            checked={timeouts}
            onChange={(e) => setTimeouts(e.target.checked)}
          />{' '}
          Allow 60-second timeouts for local rule matches
        </label>
      </p>
      <p>
        <label>
          Blocked words, comma separated{' '}
          <input value={words} onChange={(e) => setWords(e.target.value)} />
        </label>
      </p>
      <p>
        <label>
          Exempt role IDs, comma separated{' '}
          <input value={roles} onChange={(e) => setRoles(e.target.value)} />
        </label>
      </p>
      <button disabled={busy} onClick={() => void save()}>
        Save and connect bot
      </button>
      <button
        disabled={busy}
        onClick={() =>
          void request('status')
            .then((d) =>
              setStatus(
                `Discord: ${d.connected ? 'connected' : 'offline'}; plugin: ${d.pluginOnline ? 'connected' : 'offline'}. ${d.lastError ?? ''}`,
              ),
            )
            .catch((e) => setStatus(String(e)))
        }
      >
        Check connection
      </button>
      <button
        disabled={busy}
        onClick={() => {
          if (window.confirm('Disconnect Discord and remove stored credentials?'))
            void request('config', 'DELETE')
              .then(() => setStatus('Disconnected. Stored credentials removed.'))
              .catch((e) => setStatus(String(e)));
        }}
      >
        Disconnect
      </button>
      <p role="status">{status}</p>
    </details>
  );
}
