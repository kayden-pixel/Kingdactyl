import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';
import { Button, Field, InlineError } from '../components/ui';
import { IconPuzzle, IconShield } from '../components/icons';

export function LoginPage() {
  const { user, login } = useAuth();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/overview" replace />;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
    } catch (cause) {
      setError(
        cause instanceof ApiError
          ? cause.message
          : cause instanceof Error
            ? cause.message
            : 'Unable to sign in.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-shell">
      <form className="auth-card" onSubmit={onSubmit}>
        <div className="auth-brand">
          <span className="sidebar-brand-mark" aria-hidden="true">
            <IconPuzzle size={18} />
          </span>
          <div>
            <h1 className="auth-title">KingDactyl</h1>
            <p className="auth-sub">Sign in to manage your server.</p>
          </div>
        </div>

        {error && <InlineError>{error}</InlineError>}

        <Field label="Username" htmlFor="login-username" required>
          <input
            id="login-username"
            className="input"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            required
            autoFocus
          />
        </Field>

        <Field label="Password" htmlFor="login-password" required>
          <input
            id="login-password"
            className="input"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </Field>

        <Button type="submit" variant="primary" size="lg" block loading={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </Button>

        <p className="text-xs text-muted row gap-2" style={{ justifyContent: 'center' }}>
          <IconShield size={13} />
          Protected panel — sessions are cookie authenticated.
        </p>
      </form>
    </div>
  );
}
