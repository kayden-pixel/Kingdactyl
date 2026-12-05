import express from 'express';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { Config } from '../config.js';
import { requireAuth, requirePermission } from '../auth/session.js';
import { effectivePermissions } from '../auth/permissions.js';
import type { Permission } from '../contract.js';
import { RateLimiter } from '../auth/rate-limit.js';
import { redact } from '../diagnostics/errors.js';

type ProviderConfig = {
  provider: 'openai' | 'gemini' | 'ollama' | 'custom' | 'grok' | 'minimax' | 'openrouter';
  key: string;
  model: string;
  timeout: number;
  budget: number;
  daily_limit: number;
};
type Tools = {
  status: () => unknown;
  logs: () => unknown;
  plugins: () => unknown;
  start: () => Promise<unknown>;
  stop: () => Promise<unknown>;
  restart: () => Promise<unknown>;
  backup: () => Promise<unknown>;
};
const permissions: Record<keyof Tools, Permission> = {
  status: 'server:view',
  logs: 'server:console',
  plugins: 'plugins:view',
  start: 'server:control',
  stop: 'server:control',
  restart: 'server:control',
  backup: 'backups:create',
};
const writes = new Set(['start', 'stop', 'restart', 'backup']);
export function aiRouter(
  db: Db,
  config: Config,
  tools: Tools,
  audit: (actor: string, action: string) => void,
) {
  const router = express.Router();
  router.use(requireAuth);
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_credentials(user_id INTEGER PRIMARY KEY, payload TEXT NOT NULL)',
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_provider_profiles(user_id INTEGER NOT NULL, provider TEXT NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(user_id,provider))',
  );
  const key = createHash('sha256')
    .update(config.sessionSecret + 'kingdactyl-ai-credentials-v1')
    .digest();
  const limiter = new RateLimiter(15, 60000);
  const pending = new Map<string, { user: number; action: keyof Tools; expires: number }>();
  const active = new Map<number, AbortController>();
  function encrypt(value: ProviderConfig) {
    const nonce = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, nonce);
    const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64');
  }
  function read(user: number, provider?: string): ProviderConfig | undefined {
    const r = (
      provider
        ? db
            .prepare('SELECT payload FROM ai_provider_profiles WHERE user_id=? AND provider=?')
            .get(user, provider)
        : db.prepare('SELECT payload FROM ai_credentials WHERE user_id=?').get(user)
    ) as { payload: string } | undefined;
    if (!r) return;
    const b = Buffer.from(r.payload, 'base64');
    const c = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    c.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([c.update(b.subarray(28)), c.final()]).toString());
  }
  function endpoint() {
    const u = new URL(process.env.KINGDACTYL_AI_URL ?? 'http://127.0.0.1:8092');
    if (
      u.protocol !== 'http:' ||
      u.hostname !== '127.0.0.1' ||
      u.username ||
      u.password ||
      u.pathname !== '/' ||
      u.search ||
      u.hash
    )
      throw Error('AI endpoint must use loopback HTTP.');
    return u.origin;
  }
  async function upstream(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    method = body ? 'POST' : 'GET',
  ) {
    const token = process.env.KINGDACTYL_AI_INTERNAL_TOKEN;
    if (process.env.KINGDACTYL_AI_ENABLED !== '1' || !token || token.length < 32)
      throw Error('AI engine is disabled or not configured.');
    return fetch(endpoint() + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: signal ?? AbortSignal.timeout(10000),
      redirect: 'error',
    });
  }
  const wrap =
    (fn: (req: express.Request, res: express.Response) => Promise<void>) =>
    (req: express.Request, res: express.Response) => {
      void fn(req, res).catch(() => {
        if (!res.headersSent)
          res.status(503).json({
            error: 'ai_unavailable',
            message: 'AI service or provider is unavailable. The panel remains operational.',
          });
        else res.end();
      });
    };
  router.use((req, res, next) => {
    if (!limiter.check(String(req.authUser!.id)).allowed) {
      res.status(429).json({ error: 'rate_limited' });
      return;
    }
    next();
  });
  router.get(
    '/status',
    wrap(async (req, res) => {
      let online = false;
      try {
        online = (await upstream('/health')).ok;
      } catch {}
      const current = read(req.authUser!.id);
      const configured = (c: ProviderConfig | undefined) =>
        Boolean(c?.model && (c.provider === 'ollama' || c.key));
      const profiles = (
        db
          .prepare('SELECT provider FROM ai_provider_profiles WHERE user_id=?')
          .all(req.authUser!.id) as { provider: string }[]
      )
        .map((p) => read(req.authUser!.id, p.provider))
        .filter((c): c is ProviderConfig => Boolean(c));
      if (current && !profiles.some((c) => c.provider === current.provider)) profiles.push(current);
      res.json({
        enabled: process.env.KINGDACTYL_AI_ENABLED === '1',
        online,
        configured: profiles.some(configured),
        defaultProvider: current?.provider,
        defaultModel: current?.model,
        profiles: profiles.map((c) => ({
          provider: c.provider,
          model: c.model,
          configured: configured(c),
        })),
        providers: ['openai', 'gemini', 'ollama', 'custom', 'grok', 'minimax', 'openrouter'],
        unavailable: {
          chatgpt: 'Registered OAuth client and eligibility verification required.',
          anthropic: 'Not implemented or eligibility-tested.',
          antigravity: 'SDK adapter and isolation not implemented.',
        },
      });
    }),
  );
  router.get('/config', requirePermission('settings:manage'), (req, res) => {
    const c = read(req.authUser!.id);
    if (c) {
      const { key: _, ...safe } = c;
      res.json({ ...safe, configured: Boolean(c.key) || c.provider === 'ollama' });
    } else res.json({ configured: false });
  });
  router.put('/config', requirePermission('settings:manage'), (req, res) => {
    const b = req.body ?? {};
    if (
      Object.keys(b).some(
        (k) => !['provider', 'key', 'model', 'timeout', 'budget', 'daily_limit'].includes(k),
      ) ||
      !['openai', 'gemini', 'ollama', 'custom', 'grok', 'minimax', 'openrouter'].includes(
        b.provider,
      ) ||
      typeof b.model !== 'string' ||
      !b.model ||
      b.model.length > 200 ||
      typeof b.key !== 'string' ||
      b.key.length > 4096 ||
      /[\r\n]/.test(b.key)
    ) {
      res.status(400).json({ error: 'invalid_config' });
      return;
    }
    const previous = read(req.authUser!.id, b.provider) ?? read(req.authUser!.id);
    const secret = b.key || (previous && previous.provider === b.provider ? previous.key : '');
    const c: ProviderConfig = {
      provider: b.provider,
      key: secret,
      model: b.model,
      timeout: b.timeout ?? 30,
      budget: b.budget ?? 1024,
      daily_limit: b.daily_limit ?? 20000,
    };
    if (
      !Number.isInteger(c.timeout) ||
      c.timeout < 5 ||
      c.timeout > 120 ||
      !Number.isInteger(c.budget) ||
      c.budget < 64 ||
      c.budget > 4096 ||
      !Number.isInteger(c.daily_limit) ||
      c.daily_limit < 1024 ||
      c.daily_limit > 100000
    ) {
      res.status(400).json({ error: 'invalid_limits' });
      return;
    }
    db.prepare(
      'INSERT INTO ai_credentials VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET payload=excluded.payload',
    ).run(req.authUser!.id, encrypt(c));
    db.prepare(
      'INSERT INTO ai_provider_profiles VALUES(?,?,?) ON CONFLICT(user_id,provider) DO UPDATE SET payload=excluded.payload',
    ).run(req.authUser!.id, c.provider, encrypt(c));
    audit(req.authUser!.username, 'ai.configure');
    res.json({ ok: true });
  });
  router.delete('/config', requirePermission('settings:manage'), (req, res) => {
    active.get(req.authUser!.id)?.abort();
    db.prepare('DELETE FROM ai_credentials WHERE user_id=?').run(req.authUser!.id);
    db.prepare('DELETE FROM ai_provider_profiles WHERE user_id=?').run(req.authUser!.id);
    audit(req.authUser!.username, 'ai.disconnect');
    res.json({ ok: true });
  });
  router.post(
    '/models',
    requirePermission('settings:manage'),
    wrap(async (req, res) => {
      const c = read(req.authUser!.id);
      if (!c) {
        res.status(400).json({ error: 'missing_credentials' });
        return;
      }
      const r = await upstream('/models', { provider: c.provider, key: c.key, timeout: c.timeout });
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.post(
    '/chat',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const user = req.authUser!,
        b = req.body ?? {},
        c = read(user.id, typeof b.provider === 'string' ? b.provider : undefined);
      if (!c) {
        res.status(400).json({ error: 'missing_credentials' });
        return;
      }
      if (
        Object.keys(b).some(
          (k) =>
            !['message', 'mode', 'conversation', 'provider', 'model', 'includeContext'].includes(k),
        ) ||
        (b.includeContext !== undefined && typeof b.includeContext !== 'boolean') ||
        (b.model !== undefined &&
          (typeof b.model !== 'string' || !b.model || b.model.length > 200)) ||
        !['Control', 'Deep Research'].includes(b.mode) ||
        typeof b.message !== 'string' ||
        b.message.length > 8000 ||
        typeof b.conversation !== 'string' ||
        !/^[-a-zA-Z0-9]{1,64}$/.test(b.conversation)
      ) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      if (active.has(user.id)) {
        res.status(409).json({ error: 'request_running' });
        return;
      }
      const abort = new AbortController();
      active.set(user.id, abort);
      const timer = setTimeout(() => abort.abort(), c.timeout * 1000 + 2000);
      res.on('close', () => abort.abort());
      try {
        const context: string[] = [];
        if (b.includeContext === true) {
          const allowed = effectivePermissions(user.role, user.sections);
          for (const action of ['status', 'logs', 'plugins'] as const) {
            if (user.isOwner || allowed.includes(permissions[action])) {
              context.push(
                redact(JSON.stringify({ tool: action, result: await tools[action]() })).slice(
                  0,
                  3000,
                ),
              );
            }
          }
          audit(user.username, 'ai.diagnostic_context_shared');
        }
        const response = await upstream(
          '/chat',
          {
            ...c,
            model: b.model ?? c.model,
            user: String(user.id),
            conversation: b.conversation,
            mode: b.mode,
            message: redact(b.message),
            context,
            allowed_actions:
              b.mode === 'Control'
                ? [...writes].filter(
                    (name) =>
                      user.isOwner ||
                      effectivePermissions(user.role, user.sections).includes(
                        permissions[name as keyof Tools],
                      ),
                  )
                : [],
          },
          abort.signal,
        );
        if (!response.ok) {
          res
            .status(response.status)
            .type('json')
            .send(await response.text());
          return;
        }
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        for await (const chunk of response.body ?? []) {
          if (!res.write(chunk))
            await new Promise<void>((resolve) => {
              const done = () => {
                res.off('drain', done);
                res.off('close', done);
                resolve();
              };
              res.once('drain', done);
              res.once('close', done);
            });
          if (abort.signal.aborted) break;
        }
        audit(user.username, 'ai.chat');
        res.end();
      } finally {
        clearTimeout(timer);
        active.delete(user.id);
      }
    }),
  );
  router.get(
    '/history/:conversation',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const id = String(req.params.conversation);
      if (!/^[-a-zA-Z0-9]{1,64}$/.test(id)) {
        res.status(400).end();
        return;
      }
      const r = await upstream(`/history/${req.authUser!.id}/${id}`);
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.get(
    '/preferences',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const r = await upstream(`/preferences/${req.authUser!.id}`);
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.put(
    '/preferences',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      if (typeof req.body?.knowledge_enabled !== 'boolean' || Object.keys(req.body).length !== 1) {
        res.status(400).json({ error: 'invalid_preferences' });
        return;
      }
      const r = await upstream(
        `/preferences/${req.authUser!.id}`,
        { knowledge_enabled: req.body.knowledge_enabled },
        undefined,
        'PUT',
      );
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.get(
    '/knowledge',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const r = await upstream(`/knowledge/${req.authUser!.id}`);
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.delete(
    '/knowledge',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const r = await upstream(`/knowledge/${req.authUser!.id}`, undefined, undefined, 'DELETE');
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.post(
    '/knowledge',
    requirePermission('server:console'),
    wrap(async (req, res) => {
      const b = req.body ?? {};
      if (b.confirmed !== true) {
        res.status(400).json({ error: 'confirmation_required' });
        return;
      }
      const r = await upstream('/knowledge', {
        user: String(req.authUser!.id),
        title: b.title,
        text: b.text,
        url: b.url,
        version: b.version ?? '',
        confirmed: true,
      });
      res
        .status(r.status)
        .type('json')
        .send(await r.text());
    }),
  );
  router.post(
    '/tools/:action',
    wrap(async (req, res) => {
      if (process.env.KINGDACTYL_AI_ENABLED !== '1') {
        res.status(503).json({ error: 'ai_disabled' });
        return;
      }
      const action = String(req.params.action) as keyof Tools,
        user = req.authUser!;
      if (
        Object.keys(req.body ?? {}).some((k) => !['mode', 'approval'].includes(k)) ||
        !['Control', 'Deep Research'].includes(req.body?.mode)
      ) {
        res.status(400).json({ error: 'invalid_tool_request' });
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(permissions, action)) {
        res.status(404).json({ error: 'unknown_tool' });
        return;
      }
      if (
        !user.isOwner &&
        !effectivePermissions(user.role, user.sections).includes(permissions[action])
      ) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
      if (writes.has(action)) {
        if (req.body?.mode !== 'Control') {
          res.status(403).json({ error: 'research_is_read_only' });
          return;
        }
        for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
        const approval = pending.get(String(req.body?.approval));
        if (!approval) {
          if (pending.size > 1000) {
            res.status(429).end();
            return;
          }
          const id = randomUUID();
          pending.set(id, { user: user.id, action, expires: Date.now() + 60000 });
          res.json({
            approval: id,
            preview: { action, requiresConfirmation: true, expiresInSeconds: 60 },
          });
          return;
        }
        if (
          approval.user !== user.id ||
          approval.action !== action ||
          approval.expires < Date.now()
        ) {
          res.status(403).json({ error: 'invalid_approval' });
          return;
        }
        pending.delete(String(req.body.approval));
      }
      const result = await tools[action]();
      audit(user.username, 'ai.tool.' + action);
      res.json({ result });
    }),
  );
  return router;
}
