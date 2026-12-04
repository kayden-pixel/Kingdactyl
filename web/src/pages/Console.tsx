import { Link } from 'react-router-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { consoleApi } from '../lib/api';
import { useSocket, useSocketEvent } from '../hooks/useSocket';
import type { ConsoleLine, StartupIssue } from '../lib/types';
import { formatClock } from '../lib/format';
import { Button, Card, ErrorState, InlineError, Skeleton } from '../components/ui';
import {
  IconDownload,
  IconFilter,
  IconRefresh,
  IconSearch,
  IconTerminal,
  IconTrash,
  IconWarning,
} from '../components/icons';
import { useToast } from '../components/ToastProvider';
import { useAuth } from '../context/AuthContext';

const MAX_LINES = 2000;

export function ConsolePage() {
  const toast = useToast();
  const { can } = useAuth();
  const { socket, status: socketStatus } = useSocket();

  const [lines, setLines] = useState<ConsoleLine[]>([]);
  const [filter, setFilter] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [showErrors, setShowErrors] = useState(true);
  const [unreadErrors, setUnreadErrors] = useState(0);
  useEffect(()=>{let alive=true;const poll=()=>fetch('/api/errors',{credentials:'include'}).then(r=>r.ok?r.json():null).then(d=>{if(alive&&d)setUnreadErrors(d.unread);}).catch(()=>undefined);void poll();const t=setInterval(()=>void poll(),15000);return()=>{alive=false;clearInterval(t);};},[]);
  const [showInternal, setShowInternal] = useState(false);
  const [command, setCommand] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [issues, setIssues] = useState<StartupIssue[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [sending, setSending] = useState(false);

  const viewRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastSeq = useRef(0);

  const loadHistory = useCallback(async () => {
    setLoadingInitial(true);
    setLoadError(null);
    try {
      const response = await consoleApi.logs(0, 500, '');
      setLines(response.lines);
      lastSeq.current = response.lastSeq;
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause : new Error(String(cause)));
    } finally {
      setLoadingInitial(false);
    }
  }, []);

  const loadIssues = useCallback(async () => {
    try {
      const response = await consoleApi.issues();
      setIssues(response.issues);
    } catch {
      setIssues([]);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
    void loadIssues();
  }, [loadHistory, loadIssues]);

  // Live lines.
  useSocketEvent<ConsoleLine>(socket, 'console:line', (line) => {
    setLines((previous) => {
      const next = [...previous, line];
      return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
    });
    lastSeq.current = Math.max(lastSeq.current, line.seq);
  });

  // Startup / runtime issues raised by the server.
  useSocketEvent<StartupIssue>(socket, 'issue', (issue) => {
    setIssues((previous) =>
      previous.some((entry) => entry.at === issue.at && entry.message === issue.message)
        ? previous
        : [...previous, issue],
    );
  });

  // Reconnect: pull the lines that were buffered while we were away.
  useEffect(() => {
    if (socketStatus !== 'connected') return;
    void consoleApi
      .logs(lastSeq.current, 500, '')
      .then((response) => {
        if (response.lines.length === 0) return;
        setLines((previous) => {
          const known = new Set(previous.map((line) => line.seq));
          const fresh = response.lines.filter((line) => !known.has(line.seq));
          const next = [...previous, ...fresh];
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
        });
        lastSeq.current = Math.max(lastSeq.current, response.lastSeq);
      })
      .catch(() => undefined);
  }, [socketStatus, socket]);

  // Follow the output only while the view is already at the bottom, so
  // scrolling back through the log is not fought by the auto-scroll.
  const stickToBottom = useRef(true);

  useEffect(() => {
    const node = viewRef.current;
    if (!node) return;

    const onScroll = () => {
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      stickToBottom.current = distance < 40;
    };
    node.addEventListener('scroll', onScroll, { passive: true });
    return () => node.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!autoScroll) return;
    const node = viewRef.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [lines, autoScroll, filter]);

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    // The panel's own status checks are hidden by default so the console
    // shows real server output instead of polling noise.
    const internalFiltered = showInternal ? lines : lines.filter((line) => !line.internal);
    const base = showErrors ? internalFiltered : internalFiltered.filter(line=>!(/ERROR|SEVERE|Exception|^\s+at /.test(line.text)));
    if (!needle) return base;
    return base.filter((line) => line.text.toLowerCase().includes(needle));
  }, [lines, filter, showInternal, showErrors]);

  const commandPending = useRef(false);
  const submitCommand = useCallback(async () => {
    const value = command.trim();
    if (!value || commandPending.current) return;
    commandPending.current = true;
    setSending(true);
    try {
      await consoleApi.command(value);
      setHistory((previous) => [value, ...previous.filter((entry) => entry !== value)].slice(0, 50));
      setHistoryIndex(null);
      setCommand('');
      setLines((previous) => [
        ...previous,
        {
          seq: -previous.length,
          at: Date.now(),
          stream: 'system',
          text: `> ${value}`,
        },
      ]);
      // Keep the caret in the input so several commands can be sent in a row.
      inputRef.current?.focus();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The command could not be sent.');
    } finally {
      setSending(false);
      commandPending.current = false;
    }
  }, [command, toast]);

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      // The form handles the submission; this keeps the key from inserting a
      // newline and stops the browser's default behaviour.
      event.preventDefault();
      void submitCommand();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (history.length === 0) return;
      const nextIndex = historyIndex === null ? 0 : Math.min(historyIndex + 1, history.length - 1);
      setHistoryIndex(nextIndex);
      setCommand(history[nextIndex] ?? '');
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (historyIndex === null) return;
      const nextIndex = historyIndex - 1;
      if (nextIndex < 0) {
        setHistoryIndex(null);
        setCommand('');
        return;
      }
      setHistoryIndex(nextIndex);
      setCommand(history[nextIndex] ?? '');
      return;
    }
    if (event.key === 'Escape') {
      setCommand('');
      setHistoryIndex(null);
    }
  }

  async function handleClear() {
    try {
      await consoleApi.clear();
      setLines([]);
      toast.success('Console buffer cleared.');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The console could not be cleared.');
    }
  }

  async function handleExport() {
    try {
      const blob = await consoleApi.export();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `kingdactyl-console-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success('Console exported.');
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'The console could not be exported.');
    }
  }

  return (
    <div className="page page-console">
      <div className="page-header">
        <div>
          <h1 className="page-title">Console</h1>
          <p className="page-description">
            Live server output and console commands. Use the up and down arrows to walk through
            previously sent commands.
          </p>
        </div>
        <div className="page-actions"><Link to="/errors">Errors ({unreadErrors})</Link><label><input type="checkbox" checked={showErrors} onChange={e=>setShowErrors(e.target.checked)}/> Show Errors</label>
          <span
            className="badge"
            title={
              socketStatus === 'connected'
                ? 'Streaming live'
                : socketStatus === 'connecting'
                  ? 'Reconnecting to the live stream'
                  : 'Live stream disconnected'
            }
          >
            <span
              className={`status-dot ${
                socketStatus === 'connected'
                  ? 'online'
                  : socketStatus === 'connecting'
                    ? 'starting'
                    : 'offline'
              }${socketStatus === 'connecting' ? ' pulse' : ''}`}
              aria-hidden="true"
            />
            {socketStatus === 'connected'
              ? 'Streaming'
              : socketStatus === 'connecting'
                ? 'Reconnecting…'
                : 'Offline'}
          </span>
        </div>
      </div>

      {issues.length > 0 && (
        <Card
          title="Startup issues"
          subtitle="Errors and warnings detected during the last startup"
          actions={
            <Button size="sm" variant="ghost" onClick={() => void loadIssues()}>
              <IconRefresh size={13} />
              Refresh
            </Button>
          }
        >
          <ul className="stack gap-2">
            {issues.map((issue, index) => (
              <li
                key={`${issue.at}-${index}`}
                className={`inline-${issue.severity === 'error' ? 'error' : 'warning'}`}
              >
                <IconWarning size={14} style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <span className="mono text-xs text-muted">{formatClock(issue.at)}</span>{' '}
                  <span>{issue.message}</span>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card flush className="console">
        <div className="console-toolbar">
          <div className="search-input grow" style={{ maxWidth: 320 }}>
            <IconSearch size={14} className="search-icon" />
            <input
              className="input"
              placeholder="Filter output…"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              aria-label="Filter console output"
            />
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(event) => setAutoScroll(event.target.checked)}
            />
            Auto-scroll
          </label>
          <label className="switch" title="Show the panel's own status checks (list, tps, mspt)">
            <input
              type="checkbox"
              checked={showInternal}
              onChange={(event) => setShowInternal(event.target.checked)}
            />
            Show panel checks
          </label>
          <Button size="sm" variant="ghost" onClick={() => void loadHistory()}>
            <IconRefresh size={13} />
            Reload
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void handleClear()} disabled={!can('server:console')}>
            <IconTrash size={13} />
            Clear
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void handleExport()}>
            <IconDownload size={13} />
            Export
          </Button>
        </div>

        <div className="console-view" ref={viewRef} role="log" aria-live="polite" aria-label="Console output">
          {loadingInitial && lines.length === 0 ? (
            <div style={{ padding: '0 16px' }}>
              <Skeleton height={280} />
            </div>
          ) : loadError && lines.length === 0 ? (
            <ErrorState error={loadError} onRetry={() => void loadHistory()} />
          ) : filtered.length === 0 ? (
            <div className="state-block">
              <div className="state-icon">
                <IconTerminal size={20} />
              </div>
              <p className="state-title">
                {filter ? 'No lines match this filter' : 'No console output yet'}
              </p>
              <p className="state-desc">
                {filter
                  ? 'Clear the filter to see the full buffer.'
                  : 'Console lines appear here as soon as the server produces them.'}
              </p>
            </div>
          ) : (
            filtered.map((line) => (
              <div key={`${line.seq}-${line.at}`} className={`console-line ${line.stream}`}>
                <span className="console-time">{formatClock(line.at)}</span>
                <span className="console-text">{line.text}</span>
              </div>
            ))
          )}
        </div>

        <form
          className="console-input-bar"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCommand();
          }}
        >
          <span className="console-prompt" aria-hidden="true">
            &gt;
          </span>
          <input
            ref={inputRef}
            className="console-input"
            placeholder={can('server:command') ? 'Send a server command…' : 'You do not have permission to run commands'}
            value={command}
            disabled={!can('server:command')}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Console command"
            spellCheck={false}
            autoComplete="off"
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            loading={sending}
            disabled={!can('server:command') || command.trim().length === 0}
          >
            Send
          </Button>
        </form>
      </Card>

      {!can('server:command') && (
        <InlineError>
          Your role does not include <span className="mono">server:command</span>; console output is
          read-only.
        </InlineError>
      )}

      <p className="text-xs text-muted row gap-2">
        <IconFilter size={13} />
        Showing {filtered.length} of {lines.length} buffered lines.
        {!showInternal && ' Panel checks are hidden.'}
      </p>
    </div>
  );
}
