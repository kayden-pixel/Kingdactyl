import { aiRouter } from './ai/router.js';
import { DiscordBridge } from './integrations/discord.js';
import { ErrorStore, report, redact } from './diagnostics/errors.js';
import { AppliedState } from './minecraft/applied-state.js';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { Server as SocketServer } from 'socket.io';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { ConfigFileDescriptor, Permission, Role, Section } from './contract.js';
import { SECTIONS } from './contract.js';
import { AuditLog } from './audit.js';
import {
  SessionManager,
  attachUser,
  clearSessionCookie,
  requireAuth,
  requirePermission,
  setSessionCookie,
  toSessionUser,
} from './auth/session.js';
import { fakeVerifyDelay, hashPassword, verifyPassword } from './auth/password.js';
import {
  permissionsForRole,
  assignableRoles,
  canAssignRole,
  effectivePermissions,
  roleHasPanelAccess,
} from './auth/permissions.js';
import { RateLimiter, rateLimit } from './auth/rate-limit.js';
import { MinecraftController } from './minecraft/controller.js';
import { PerformanceMonitor } from './minecraft/monitor.js';
import { PlayerManager } from './minecraft/players.js';
import { FileManager, FileAccessError } from './files/manager.js';
import { PluginManager } from './plugins/manager.js';
import { ConfigEditor, ConfigValidationError } from './config/editor.js';
import { BackupManager } from './backups/manager.js';
import { Scheduler } from './scheduler/scheduler.js';
import { NetworkService } from './network/service.js';
import { AccountService } from './accounts.js';
import { MinecraftManagement } from './minecraft/management.js';
import { ResourceLockService, ResourceLockError, pluginFilesOnDisk } from './security/locks.js';
import { PluginUpdater } from './plugins/updater.js';
import {
  exportDatabase,
  importDatabase,
  inspectDatabase,
  listSnapshotFiles,
  readSnapshotFile,
  validateSnapshot,
  writeSnapshotFile,
} from './db/portability.js';

/**
 * The KingDactyl HTTP and WebSocket server.
 *
 * Every route is registered here so the whole API surface is visible in
 * one place. Routes that mutate state check the caller's permission and
 * write an audit entry.
 */
export class KingDactylServer {
  readonly app: Express;
  private readonly sessions: SessionManager;
  private readonly audit: AuditLog;
  private readonly controller: MinecraftController;
  private readonly monitor: PerformanceMonitor;
  private readonly players: PlayerManager;
  private readonly files: FileManager;
  private readonly plugins: PluginManager;
  private readonly configEditor: ConfigEditor;
  private readonly backups: BackupManager;
  private readonly scheduler: Scheduler;
  private readonly network: NetworkService;
  private readonly accounts: AccountService;
  private readonly minecraftManagement: MinecraftManagement;
  private readonly locks: ResourceLockService;
  private readonly pluginUpdater: PluginUpdater;
  private readonly loginLimiter = new RateLimiter(10, 15 * 60_000);
  private readonly apiLimiter = new RateLimiter(600, 60_000);

  /**
   * Uploads are held in memory and capped. The server directory is small
   * enough that buffering a plugin jar or a world archive is safe.
   */
  private readonly upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 512 * 1024 * 1024, files: 1 },
  });
  private readonly runningPlugins = new Map<string, boolean>();
  private readonly appliedState: AppliedState;
  private readonly errors: ErrorStore;
  private readonly discord: DiscordBridge;
  private httpServer: ReturnType<Express['listen']> | null = null;
  private io: SocketServer | null = null;
  private socketTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly config: Config,
    private readonly db: Db,
  ) {
    this.app = express();
    this.errors = new ErrorStore(db);
    this.sessions = new SessionManager(db, config.sessionSecret, config.sessionHours);
    this.audit = new AuditLog(db);
    this.discord = new DiscordBridge(db,config,(actor,action)=>this.audit.record({actor,action}));
    this.controller = new MinecraftController({
      config,
      logFile: `${config.dataDir}/console.log`,
    });
    this.monitor = new PerformanceMonitor(config, this.controller);
    this.players = new PlayerManager(config, db, this.controller);
    this.files = new FileManager(config);
    this.plugins = new PluginManager(config, db);
    this.configEditor = new ConfigEditor(config, db);
    this.appliedState = new AppliedState(config.serverDir, path.join(config.dataDir, 'applied-startup.json'));
    this.controller.on('line', line => {
      this.errors.ingest(line);
      const match = /\[(.+?)\] (Enabling|Disabling) (.+?) v/.exec(line.text);
      if (match) this.runningPlugins.set(match[3]!, match[2] === 'Enabling');
      const failed = /Error occurred while enabling (\S+)/.exec(line.text);
      if (failed) this.runningPlugins.set(failed[1]!, false);
    });
    this.controller.on('state', state => {
      if (state === 'starting') {
        this.runningPlugins.clear();
        let jars: string[] = [];
        try { jars = fs.readdirSync(path.join(config.serverDir, 'plugins')).filter(name => name.endsWith('.jar')).map(name => 'plugins/' + name); } catch { /* no plugins */ }
        this.appliedState.begin([...this.configEditor.descriptors.map(file => file.path), ...jars]);
      }
      if (state === 'online') this.appliedState.verifiedOnline();
    });
    this.backups = new BackupManager(config, db, this.controller);
    this.network = new NetworkService(config, this.controller);
    this.accounts = new AccountService(db);
    this.minecraftManagement = new MinecraftManagement(config, this.controller);
    this.locks = new ResourceLockService(db);
    this.pluginUpdater = new PluginUpdater(config, db);
    this.scheduler = new Scheduler(db, {
      onBackup: async (task) => {
        const backup = await this.backups.create({ origin: 'scheduled', includesWorlds: true });
        return `Created backup ${backup.fileName} (${backup.size} bytes).`;
      },
      onCommand: async (task) => {
        if (!task.command) throw new Error('The task has no command configured.');
        this.controller.sendCommand(task.command);
        return `Ran command: ${task.command}`;
      },
      onRestart: async (task) => {
        await this.controller.restart();
        return 'Restarted the Minecraft server.';
      },
      onAnnouncement: async (task) => {
        const message = task.command ?? 'Scheduled task notice.';
        this.players.announce(message);
        return `Announced: ${message}`;
      },
    });

    this.registerMiddleware();
    this.registerRoutes();
  }

  /** Starts the HTTP server and the background workers. */
  async start(): Promise<void> {
    this.controller.loadHistory(this.config.consoleBufferSize);
    this.monitor.start();
    this.scheduler.start();

    // Refresh TPS and MSPT periodically. The commands are cheap and the
    // values are what the performance panel displays.
    const tickTimer = setInterval(() => {
      this.monitor.refreshTickMetrics().catch(() => undefined);
    }, 30_000);
    tickTimer.unref?.();

    await new Promise<void>((resolve) => {
      this.httpServer = this.app.listen(this.config.port, this.config.host, () => {
        resolve();
      });
    });

    // Socket.IO must be attached to the running HTTP server, so it is
    // created after the listener exists rather than in the constructor.
    this.registerSocket();
    void this.discord.start();
  }

  /**
   * Starts the Minecraft server the panel manages.
   *
   * The panel owns the Minecraft process, so it is started through the same
   * controller the console and the start button use.
   */
  async startMinecraft(): Promise<void> {
    await this.controller.start();
  }

  async stop(): Promise<void> {
    if (this.socketTimer) clearInterval(this.socketTimer);
    this.socketTimer = null;
    this.monitor.stop();
    this.scheduler.stop();

    if (['online', 'starting', 'stopping'].includes(this.controller.currentState)) {
      await this.controller.stop().catch(() => undefined);
    }
    this.discord.stop();

    // Closing the Socket.IO server also closes the HTTP listener.
    if (this.io) {
      await new Promise<void>((resolve) => {
        this.io!.close(() => resolve());
      });
      this.io = null;
      return;
    }

    await new Promise<void>((resolve) => {
      if (!this.httpServer) {
        resolve();
        return;
      }
      this.httpServer.close(() => resolve());
    });
  }

  // -------------------------------------------------------------------------
  // Middleware
  // -------------------------------------------------------------------------

  private registerMiddleware(): void {
    this.app.set('trust proxy', this.config.trustProxy ? 1 : false);
    this.app.disable('x-powered-by');

    this.app.use(
      helmet({
        // The API serves JSON and the frontend is a separate static bundle.
        contentSecurityPolicy: false,
        crossOriginEmbedderPolicy: false,
      }),
    );
    this.app.use('/api',(req,res,next)=>{
      if(['GET','HEAD','OPTIONS'].includes(req.method)){next();return;}
      const origin=req.get('origin');
      if(origin){
        try{const expected=this.config.panelUrl?new URL(this.config.panelUrl).origin:`${req.protocol}://${req.get('host')}`;
          if(new URL(origin).origin===expected){next();return;}
        }catch{/* Invalid/null browser origins are not trusted. */}
        res.status(403).json({error:'untrusted_origin'});return;
      }
      if(['cross-site','same-site'].includes(req.get('sec-fetch-site')??'')){res.status(403).json({error:'untrusted_origin'});return;}
      next();
    });
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: false, limit: '10mb' }));
    this.app.use(cookieParser());
    this.app.use(attachUser({ sessions: this.sessions }));

    // The API is rate limited as a whole; login has a stricter limit.
    this.app.use('/api', rateLimit(this.apiLimiter, this.config.trustProxy));
  }

  /**
   * Wraps an async handler so rejections become error responses.
   *
   * The request and response are passed explicitly because the wrapped
   * function is defined inside the route callback.
   */
  private async handler(
    req: Request,
    res: Response,
    fn: (request: Request, response: Response) => Promise<void>,
  ): Promise<void> {
    try {
      await fn(req, res);
    } catch (error) {
      this.handleError(error, res);
    }
  }

  private handleError(error: unknown, res: Response): void {
    if (error instanceof FileAccessError) {
      res.status(error.statusCode).json({ error: 'file_error', message: error.message });
      return;
    }
    if (error instanceof ConfigValidationError) {
      res.status(400).json({ error: 'invalid_config', message: error.message });
      return;
    }
    if (error instanceof ResourceLockError) {
      res.status(403).json({
        error: 'resource_locked',
        message: error.message,
        lock: {
          path: error.lock.path,
          kind: error.lock.kind,
          reason: error.lock.reason,
          lockedBy: error.lock.lockedBy,
          createdAt: error.lock.createdAt,
        },
      });
      return;
    }

    const message = error instanceof Error ? error.message : String(error);
    // Log the real error server side; the client gets a safe message.
    console.error('[kingdactyl]', redact(error instanceof Error ? error.stack ?? error.message : String(error)));
    res.status(500).json({
      error: 'internal_error',
      message: 'The request could not be completed. Check the private panel log for details.',
    });
  }

  private actor(req: Request): string {
    return req.authUser?.username ?? 'anonymous';
  }

  /**
   * Reads a requested section list.
   *
   * Anything that is not a known section is ignored, so a stale client cannot
   * grant a section that does not exist.
   */
  private parseRequestedSections(value: unknown): Section[] {
    if (!Array.isArray(value)) return [];
    const requested = value.filter((entry): entry is string => typeof entry === 'string');
    return SECTIONS.filter((section) => requested.includes(section));
  }

  /**
   * Refuses a change to a locked resource.
   *
   * The owner is never blocked: a lock exists to stop other people, not to
   * lock the owner out of their own server. Every refused attempt is written
   * to the audit log, because a refused attempt is exactly what an owner
   * wants to see.
   */
  private assertResourceUnlocked(resourcePath: string, req: Request): void {
    const user = req.authUser;
    if (!user) return;
    try {
      this.locks.assertAllowedDeep({
        path: resourcePath,
        isOwner: user.isOwner,
        serverDir: this.config.serverDir,
      });
    } catch (error) {
      if (error instanceof ResourceLockError) {
        this.audit.record({
          actor: user.username,
          action: 'security.lock_violation',
          target: resourcePath,
          metadata: {
            lockPath: error.lock.path,
            lockKind: error.lock.kind,
            lockReason: error.lock.reason,
            lockedBy: error.lock.lockedBy,
          },
        });
      }
      throw error;
    }
  }

  private clientIp(req: Request): string | null {
    return req.socket.remoteAddress ?? null;
  }

  // -------------------------------------------------------------------------
  // Routes
  // -------------------------------------------------------------------------

  private registerRoutes(): void {
    const api = express.Router();
    api.use(this.discord.router);

    api.get('/errors', requirePermission('server:console'), (req,res)=>res.json({errors:this.errors.list(),unread:this.errors.unread(req.authUser!.id)}));
    api.post('/errors/read', requirePermission('server:console'), (req,res)=>{ this.errors.read(req.authUser!.id); res.json({ok:true}); });
    api.post('/errors/:id/resolve', requirePermission('server:command'), (req,res)=>{ this.errors.resolve(String(req.params.id)); this.audit.record({actor:this.actor(req),action:'errors.resolve',target:String(req.params.id)}); res.json({ok:true}); });
    api.get('/errors/:id/report', requirePermission('server:console'), (req,res)=>{
      const error=this.errors.get(String(req.params.id));
      if(!error){res.status(404).json({error:'not_found'});return;}
      const format=String(req.query.format??'html');
      const environment: Record<string,string>={panel:'Kingdactyl',minecraft:'not recorded',java:'not recorded'};
      try {const saved=JSON.parse(error.environment??'{}');for(const key of ['minecraft','java','pluginVersion'])if(typeof saved[key]==='string')environment[key]=saved[key].slice(0,80);}catch{/* Older reports may have no version snapshot. */}
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox");
      if(format==='json') {res.json({...error,environment});return;}
      if(format==='txt') {res.type('text/plain').send(redact(JSON.stringify({...error,environment},null,2)));return;}
      res.type('html').send(report(error,environment));
    });

    api.use('/ai', aiRouter(this.db,this.config,{
      status:()=>({state:this.controller.currentState}),
      logs:()=>this.controller.getLines({limit:100}).map(line=>({...line,text:redact(line.text)})),
      plugins:()=>fs.existsSync(path.join(this.config.serverDir,'plugins'))?fs.readdirSync(path.join(this.config.serverDir,'plugins')).filter(name=>name.endsWith('.jar')):[],
      start:()=>this.controller.start(),stop:()=>this.controller.stop(),restart:()=>this.controller.restart(),
      backup:()=>this.backups.create({origin:'manual',includesWorlds:true}),
    },(actor,action)=>this.audit.record({actor,action})));

    // -- health -------------------------------------------------------------
    api.get('/health', (req, res) => {
      res.json({
        status: 'ok',
        version: '1.0.0',
        uptimeSeconds: Math.floor(process.uptime()),
      });
    });

    // -- authentication -----------------------------------------------------
    api.post(
      '/auth/login',
      rateLimit(this.loginLimiter, this.config.trustProxy),
      (req, res) => {
        void this.handler(req, res, async (request, response) => {
          const username = String(request.body?.username ?? '').trim();
          const password = String(request.body?.password ?? '');

          if (!username || !password) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'A username and password are required.',
            });
            return;
          }

          const row = this.db
            .prepare(
              'SELECT id, username, password_hash, role, created_at, last_login_at, account_id, disabled FROM users WHERE username = ?',
            )
            .get(username) as
            | {
                id: number;
                username: string;
                password_hash: string;
                role: Role;
                created_at: string;
                last_login_at: string | null;
                account_id: string | null;
                disabled: number;
              }
            | undefined;

          if (!row) {
            // Spend the same time as a real check so timing does not leak
            // whether the account exists.
            await fakeVerifyDelay();
            response.status(401).json({
              error: 'invalid_credentials',
              message: 'That username and password combination is not correct.',
            });
            return;
          }

          const valid = await verifyPassword(password, row.password_hash);
          if (!valid) {
            this.audit.record({
              actor: username,
              action: 'auth.login_failed',
              ip: this.clientIp(request),
            });
            response.status(401).json({
              error: 'invalid_credentials',
              message: 'That username and password combination is not correct.',
            });
            return;
          }

          // A disabled account cannot sign in even with the right password.
          if (row.disabled === 1) {
            this.audit.record({
              actor: username,
              action: 'auth.login_blocked',
              ip: this.clientIp(request),
            });
            response.status(403).json({
              error: 'account_disabled',
              message: 'This account has been disabled.',
            });
            return;
          }

          // The lower ranks are staff records without panel access. Signing
          // in is refused rather than showing an empty panel.
          if (!roleHasPanelAccess(row.role)) {
            this.audit.record({
              actor: username,
              action: 'auth.login_no_panel_access',
              ip: this.clientIp(request),
            });
            response.status(403).json({
              error: 'no_panel_access',
              message: 'This role does not have access to the panel.',
            });
            return;
          }

          const token = this.sessions.create(
            row.id,
            this.clientIp(request),
            request.headers['user-agent'] ?? null,
          );
          setSessionCookie(
            response,
            token,
            this.config.port === 443 || this.config.trustProxy,
            this.config.sessionHours * 3600_000,
          );

          this.db
            .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
            .run(new Date().toISOString(), row.id);

          this.audit.record({
            actor: row.username,
            action: 'auth.login',
            ip: this.clientIp(request),
          });

          response.json({
            user: toSessionUser({
              ...row,
              last_login_at: new Date().toISOString(),
            }),
          });
        });
      },
    );

    api.post('/auth/logout', requireAuth, (req, res) => {
      if (req.sessionId) this.sessions.revoke(req.sessionId);
      clearSessionCookie(res);
      this.audit.record({ actor: this.actor(req), action: 'auth.logout', ip: this.clientIp(req) });
      res.json({ ok: true });
    });

    api.get('/auth/me', requireAuth, (req, res) => {
      const user = req.authUser!;
      const row = this.db
        .prepare(
          'SELECT id, account_id, username, role, created_at, last_login_at, disabled, minecraft_uuid, auto_op FROM users WHERE id = ?',
        )
        .get(user.id) as {
        id: number;
        account_id: string | null;
        username: string;
        role: Role;
        created_at: string;
        last_login_at: string | null;
        disabled: number;
        minecraft_uuid: string | null;
        auto_op: number;
      };
      const account = this.accounts.get(user.id);
      res.json({
        user: {
          ...toSessionUser(row),
          isOwner: this.accounts.isOwner(row.account_id),
          minecraftName: account?.minecraftName ?? null,
        },
        permissions: permissionsForRole(row.role),
        ownerAccountId: this.accounts.ownerAccountId(),
      });
    });

    /**
     * Lets the signed-in account change its own username and password.
     *
     * The immutable account identifier is never exposed for change, so
     * ownership stays with the same account after a rename.
     */
    api.patch('/auth/me', requireAuth, (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const account = this.accounts.get(request.authUser!.id);
        if (!account) {
          response.status(404).json({ error: 'not_found', message: 'That account was not found.' });
          return;
        }

        if (request.body?.username !== undefined) {
          const username = String(request.body.username).trim();
          if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The username must be 3 to 32 letters, digits, dots, dashes or underscores.',
            });
            return;
          }
          const clash = this.accounts.getByUsername(username);
          if (clash && clash.id !== account.id) {
            response.status(409).json({
              error: 'username_taken',
              message: 'That username is already in use.',
            });
            return;
          }
          this.accounts.rename(account.id, username);
          this.audit.record({
            actor: this.actor(request),
            action: 'auth.username_changed',
            target: username,
          });
        }

        if (request.body?.password !== undefined) {
          const password = String(request.body.password);
          if (password.length < 12) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The password must be at least 12 characters long.',
            });
            return;
          }
          const passwordHash = await hashPassword(password);
          this.accounts.setPasswordHash(account.id, passwordHash);

          // Every other session of this account is invalidated. The session
          // that made the change stays signed in.
          for (const session of this.sessions.listForUser(account.id)) {
            if (session.id !== request.sessionId) this.sessions.revoke(session.id);
          }
          this.audit.record({
            actor: this.actor(request),
            action: 'auth.password_changed',
            target: account.username,
          });
        }

        const updated = this.accounts.get(account.id);
        response.json({
          ok: true,
          user: updated
            ? {
                ...toSessionUser({
                  id: updated.id,
                  account_id: updated.accountId,
                  username: updated.username,
                  role: updated.role,
                  created_at: updated.createdAt,
                  last_login_at: updated.lastLoginAt,
                  disabled: updated.disabled ? 1 : 0,
                  minecraft_uuid: updated.minecraftUuid,
                  auto_op: updated.autoOp ? 1 : 0,
                }),
                isOwner: this.accounts.isOwner(updated.accountId),
              }
            : null,
        });
      });
    });

    api.get('/auth/sessions', requireAuth, (req, res) => {
      const sessions = this.sessions.listForUser(req.authUser!.id).map((session) => ({
        id: session.id,
        createdAt: session.created_at,
        lastSeen: session.last_seen,
        expiresAt: session.expires_at,
        ip: session.ip,
        userAgent: session.user_agent,
        revokedAt: session.revoked_at,
      }));
      res.json({ sessions });
    });

    api.delete('/auth/sessions/:id', requireAuth, (req, res) => {
      const sessions = this.sessions.listForUser(req.authUser!.id);
      const target = sessions.find((session) => session.id === String(req.params.id));
      if (!target) {
        res.status(404).json({ error: 'not_found', message: 'That session was not found.' });
        return;
      }
      this.sessions.revoke(target.id);
      this.audit.record({ actor: this.actor(req), action: 'auth.session_revoked', target: target.id });
      res.json({ ok: true });
    });

    // -- server control -----------------------------------------------------
    api.get('/server/status', requirePermission('server:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json(await this.buildStatus());
      });
    });

    api.post('/server/start', requirePermission('server:control'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        if (this.controller.currentState !== 'offline' && this.controller.currentState !== 'crashed') {
          response.status(409).json({
            error: 'already_running',
            message: 'The Minecraft server is already running.',
          });
          return;
        }
        await this.controller.start();
        this.audit.record({ actor: this.actor(request), action: 'server.start' });
        response.json({ ok: true, state: this.controller.currentState });
      });
    });

    api.post('/server/stop', requirePermission('server:control'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const force = request.body?.force === true;
        await this.controller.stop({ force });
        this.audit.record({ actor: this.actor(request), action: 'server.stop', metadata: { force } });
        response.json({ ok: true, state: this.controller.currentState });
      });
    });

    api.post('/server/restart', requirePermission('server:control'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.controller.restart();
        this.audit.record({ actor: this.actor(request), action: 'server.restart' });
        response.json({ ok: true, state: this.controller.currentState });
      });
    });

    api.get('/server/metrics', requirePermission('performance:view'), (req, res) => {
      const range = (String(req.query.range ?? '15m') as '5m' | '15m' | '1h' | '24h') ?? '15m';
      const allowed = ['5m', '15m', '1h', '24h'];
      res.json({ points: this.monitor.history(allowed.includes(range) ? range : '15m') });
    });

    api.get('/server/performance', requirePermission('performance:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json(await this.monitor.sample());
      });
    });

    // -- console ------------------------------------------------------------
    api.get('/console/logs', requirePermission('server:console'), (req, res) => {
      const after = req.query.after !== undefined ? Number(req.query.after) : undefined;
      const limit = req.query.limit !== undefined ? Number(req.query.limit) : 500;
      const filter = req.query.filter !== undefined ? String(req.query.filter) : undefined;

      const lines = this.controller.getLines({
        ...(after !== undefined && Number.isFinite(after) ? { after } : {}),
        limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 5000) : 500,
        ...(filter ? { filter } : {}),
      });

      res.json({ lines, lastSeq: lines.at(-1)?.seq ?? 0 });
    });

    api.post('/console/command', requirePermission('server:command'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const command = String(request.body?.command ?? '').trim();
        if (!command) {
          response.status(400).json({ error: 'invalid_request', message: 'A command is required.' });
          return;
        }
        if (command.includes('\n') || command.includes('\r')) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'A command cannot contain line breaks.',
          });
          return;
        }

        try {
          this.controller.sendCommand(command);
        } catch (error) {
          response.status(409).json({
            error: 'server_not_running',
            message: error instanceof Error ? error.message : String(error),
          });
          return;
        }

        this.audit.record({
          actor: this.actor(request),
          action: 'console.command',
          metadata: { command },
        });
        response.json({ ok: true });
      });
    });

    api.post('/console/clear', requirePermission('server:console'), (req, res) => {
      this.controller.clearConsole();
      this.audit.record({ actor: this.actor(req), action: 'console.clear' });
      res.json({ ok: true });
    });

    api.get('/console/export', requirePermission('server:console'), (req, res) => {
      const lines = this.controller.getLines({ limit: 100_000 });
      const body = lines
        .map((line) => `${new Date(line.at).toISOString()} [${line.stream}] ${line.text}`)
        .join('\n');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="kingdactyl-console-${Date.now()}.log"`,
      );
      res.send(body);
    });

    api.get('/console/issues', requirePermission('server:console'), (req, res) => {
      res.json({ issues: this.issues });
    });

    // -- files --------------------------------------------------------------
    api.get('/files/list', requirePermission('files:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        response.json(await this.files.list(String(request.query.path ?? '')));
      });
    });

    api.get('/files/read', requirePermission('files:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        response.json(await this.files.read(String(request.query.path ?? '')));
      });
    });

    api.put('/files/write', requirePermission('files:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const filePath = String(request.body?.path ?? '');
        const content = String(request.body?.content ?? '');
        this.assertResourceUnlocked(filePath, request);
        const backupPath = await this.files.write(filePath, content);
        this.audit.record({
          actor: this.actor(request),
          action: 'files.write',
          target: filePath,
        });
        response.json({ ok: true, backupPath });
      });
    });

    api.post('/files/mkdir', requirePermission('files:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const target = String(request.body?.path ?? '');
        this.assertResourceUnlocked(target, request);
        await this.files.mkdir(target);
        this.audit.record({
          actor: this.actor(request),
          action: 'files.mkdir',
          target: String(req.body?.path ?? ''),
        });
        response.json({ ok: true });
      });
    });

    api.post('/files/rename', requirePermission('files:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const renameFrom = String(req.body?.from ?? '');
        const renameTo = String(req.body?.to ?? '');
        this.assertResourceUnlocked(renameFrom, request);
        this.assertResourceUnlocked(renameTo, request);
        await this.files.rename(renameFrom, renameTo);
        this.audit.record({
          actor: this.actor(request),
          action: 'files.rename',
          target: String(req.body?.from ?? ''),
        });
        response.json({ ok: true });
      });
    });

    api.post('/files/move', requirePermission('files:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const moveFrom = String(req.body?.from ?? '');
        const moveTo = String(req.body?.to ?? '');
        this.assertResourceUnlocked(moveFrom, request);
        this.assertResourceUnlocked(moveTo, request);
        await this.files.move(moveFrom, moveTo);
        this.audit.record({
          actor: this.actor(request),
          action: 'files.move',
          target: String(req.body?.from ?? ''),
        });
        response.json({ ok: true });
      });
    });

    api.delete('/files/delete', requirePermission('files:delete'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const target = String(request.query.path ?? '');
        this.assertResourceUnlocked(target, request);
        await this.files.remove(target);
        this.audit.record({ actor: this.actor(request), action: 'files.delete', target });
        response.json({ ok: true });
      });
    });

    api.get('/files/download', requirePermission('files:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const file = await this.files.readBinary(String(request.query.path ?? ''));
        response.setHeader('Content-Type', 'application/octet-stream');
        response.attachment(file.name);
        response.send(file.buffer);
      });
    });

    api.post(
      '/files/upload',
      requirePermission('files:write'),
      this.upload.single('file'),
      (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const file = (req as Request & { file?: { originalname: string; buffer: Buffer; size: number } })
          .file;
        if (!file) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'No file was uploaded.',
          });
          return;
        }
        const directory = String(req.body?.path ?? '');
        const target = `${directory ? `${directory}/` : ''}${file.originalname}`;
        this.assertResourceUnlocked(target, request);
        await this.files.saveUpload(target, file.buffer, request.body?.overwrite === 'true');
        this.audit.record({
          actor: this.actor(req),
          action: 'files.upload',
          target,
          metadata: { size: file.size },
        });
        response.json({ ok: true, path: target });
      });
    });

    api.get('/files/search', requirePermission('files:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const results = await this.files.search(
          String(request.query.q ?? ''),
          String(request.query.path ?? ''),
        );
        response.json({ results });
      });
    });

    api.post('/files/extract', requirePermission('files:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const extractTarget = String(req.body?.target ?? '');
        this.assertResourceUnlocked(extractTarget, request);
        const extracted = await this.files.extractArchive(
          String(req.body?.archive ?? ''),
          extractTarget,
        );
        this.audit.record({
          actor: this.actor(req),
          action: 'files.extract',
          target: String(req.body?.archive ?? ''),
          metadata: { extracted },
        });
        response.json({ ok: true, extracted });
      });
    });

    // -- plugins ------------------------------------------------------------
    api.get('/plugins/game-versions', requirePermission('plugins:view'), (_req, res) => {
      void this.handler(_req, res, async (_request, response) => {
        const versions = await this.plugins.gameVersions();
        response.json({ versions });
      });
    });

    api.get('/plugins/search', requirePermission('plugins:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const source = String(request.query.source ?? 'modrinth');
        const result = await this.plugins.search({
          query: request.query.query ? String(request.query.query) : undefined,
          source: source === 'curseforge' ? 'curseforge' : 'modrinth',
          gameVersion: request.query.gameVersion ? String(request.query.gameVersion) : undefined,
          loader: request.query.loader ? String(request.query.loader) : undefined,
          limit: request.query.limit ? Number(request.query.limit) : undefined,
          offset: request.query.offset ? Number(request.query.offset) : undefined,
        });
        response.json(result);
      });
    });

    api.get('/plugins/installed', requirePermission('plugins:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        const plugins = await this.plugins.listInstalled();
        response.json({ plugins: plugins.map(plugin => ({ ...plugin,
          restartRequired: this.appliedState.changed('plugins/' + plugin.fileName),
          running: this.controller.currentState !== 'online' ? false : plugin.name ? this.runningPlugins.get(plugin.name) ?? null : null,
        })) });
      });
    });

    api.get('/plugins/versions', requirePermission('plugins:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const source = String(request.query.source ?? 'modrinth') === 'curseforge' ? 'curseforge' : 'modrinth';
        const versions = await this.plugins.versions(source, String(request.query.projectId ?? ''));
        response.json({ versions });
      });
    });

    api.post('/plugins/install', requirePermission('plugins:install'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const source = String(request.body?.source ?? 'modrinth') === 'curseforge' ? 'curseforge' : 'modrinth';
        // Installing replaces a jar inside the plugins folder, so the whole
        // folder is checked: a lock on it blocks the install.
        this.assertResourceUnlocked('plugins', request);
        const result = await this.plugins.install({
          source,
          projectId: String(request.body?.projectId ?? ''),
          projectSlug: request.body?.projectSlug ? String(request.body.projectSlug) : null,
          versionId: String(request.body?.versionId ?? ''),
          actor: this.actor(request),
        });
        this.audit.record({
          actor: this.actor(request),
          action: 'plugins.install',
          target: result.installed.join(', '),
          metadata: { source },
        });
        response.json(result);
      });
    });

    api.post(
      '/plugins/upload',
      requirePermission('plugins:install'),
      this.upload.single('file'),
      (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const file = (req as Request & { file?: { originalname: string; buffer: Buffer } }).file;
        if (!file) {
          response.status(400).json({ error: 'invalid_request', message: 'No file was uploaded.' });
          return;
        }
        this.assertResourceUnlocked('plugins', request);
        const result = await this.plugins.installUpload(
          file.originalname,
          file.buffer,
          this.actor(req),
          request.body?.overwrite === 'true',
        );
        this.audit.record({
          actor: this.actor(req),
          action: 'plugins.upload',
          target: result.fileName,
        });
        response.json({ ok: true, ...result, restartRequired: true });
      });
    });

    api.post('/plugins/:fileName/enable', requirePermission('plugins:install'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        this.assertResourceUnlocked(`plugins/${String(req.params.fileName)}`, request);
        const name = await this.plugins.enable(String(String(req.params.fileName)), this.actor(request));
        this.audit.record({ actor: this.actor(request), action: 'plugins.enable', target: name });
        response.json({ ok: true, fileName: name, restartRequired: true });
      });
    });

    api.post('/plugins/:fileName/disable', requirePermission('plugins:install'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        this.assertResourceUnlocked(`plugins/${String(req.params.fileName)}`, request);
        const name = await this.plugins.disable(String(String(req.params.fileName)), this.actor(request));
        this.audit.record({ actor: this.actor(request), action: 'plugins.disable', target: name });
        response.json({ ok: true, fileName: name, restartRequired: true });
      });
    });

    api.delete('/plugins/:fileName', requirePermission('plugins:remove'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        this.assertResourceUnlocked(`plugins/${String(req.params.fileName)}`, request);
        await this.plugins.remove(String(String(req.params.fileName)), this.actor(request));
        this.audit.record({
          actor: this.actor(request),
          action: 'plugins.remove',
          target: String(req.params.fileName),
        });
        response.json({ ok: true, restartRequired: true });
      });
    });

    api.get('/plugins/history', requirePermission('plugins:view'), (req, res) => {
      res.json({ installations: this.plugins.history() });
    });

    // -- plugin updates -----------------------------------------------------
    // Checking for updates only reads from the providers, so it is open to
    // anybody who may see the plugins. Applying one replaces a jar, so it
    // needs the install permission and obeys the resource locks.
    api.get('/plugins/updates', requirePermission('plugins:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json({ updates: await this.pluginUpdater.checkUpdates() });
      });
    });

    api.post('/plugins/updates', requirePermission('plugins:install'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const fileName = String(request.body?.fileName ?? '');
        const versionId = String(request.body?.versionId ?? '');
        if (!fileName || !versionId) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'A plugin file name and a version are required.',
          });
          return;
        }
        this.assertResourceUnlocked(`plugins/${fileName}`, request);
        const result = await this.pluginUpdater.update({
          fileName,
          versionId,
          actor: this.actor(request),
          reason: String(request.body?.reason ?? ''),
        });
        this.audit.record({
          actor: this.actor(request),
          action: 'plugins.update',
          target: result.fileName,
          metadata: {
            from: result.fromVersion,
            to: result.toVersion,
            backupPath: result.backupPath,
          },
        });
        response.json({ ok: true, ...result });
      });
    });

    api.get('/plugins/backups', requirePermission('plugins:view'), (req, res) => {
      res.json({ backups: this.pluginUpdater.backups() });
    });

    api.post('/plugins/rollback', requirePermission('plugins:install'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const backupId = Number(request.body?.backupId);
        if (!Number.isFinite(backupId)) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'A backup id is required.',
          });
          return;
        }
        const backup = this.pluginUpdater.backups().find(item => item.id === backupId);
        if (!backup) throw new FileAccessError('Plugin backup not found.', 404);
        this.assertResourceUnlocked('plugins/' + backup.fileName, request);
        const result = await this.pluginUpdater.rollback({
          backupId,
          actor: this.actor(request),
        });
        this.audit.record({
          actor: this.actor(request),
          action: 'plugins.rollback',
          target: result.fileName,
          metadata: { backupId, version: result.version },
        });
        response.json({ ok: true, ...result, restartRequired: true });
      });
    });

    // -- resource locks -----------------------------------------------------
    // Locks are owner only: the permission is held by the owner alone, so a
    // staff member can neither create nor remove one.
    api.get('/locks', requirePermission('resources:lock'), (req, res) => {
      res.json({
        locks: this.locks.list(),
        pluginFiles: pluginFilesOnDisk(path.join(this.config.serverDir, 'plugins')),
      });
    });

    api.post('/locks', requirePermission('resources:lock'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const target = String(request.body?.path ?? '').trim();
        const kind = String(request.body?.kind ?? 'file');
        if (!target) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'A path is required.',
          });
          return;
        }
        if (!['file', 'plugin', 'config'].includes(kind)) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'Unknown lock kind.',
          });
          return;
        }
        const lock = this.locks.lock({
          path: target,
          kind: kind as 'file' | 'plugin' | 'config',
          reason: request.body?.reason ? String(request.body.reason) : null,
          actor: this.actor(request),
        });
        this.audit.record({
          actor: this.actor(request),
          action: 'security.lock_created',
          target: lock.path,
          metadata: { kind: lock.kind, reason: lock.reason },
        });
        response.status(201).json({ ok: true, lock });
      });
    });

    api.delete('/locks', requirePermission('resources:lock'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const target = String(req.query.path ?? '').trim();
        if (!target) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'A path is required.',
          });
          return;
        }
        const removed = this.locks.unlock(target);
        if (!removed) {
          response.status(404).json({
            error: 'not_found',
            message: 'That resource was not locked.',
          });
          return;
        }
        this.audit.record({
          actor: this.actor(request),
          action: 'security.lock_removed',
          target,
        });
        response.json({ ok: true });
      });
    });

    // -- database -----------------------------------------------------------
    // The panel's records can be exported, imported and recovered. The files
    // that belong to the server itself — plugin jars and world folders — stay
    // in ordinary file storage and are never touched by these operations.
    api.get('/database', requirePermission('settings:view'), (req, res) => {
      const status = inspectDatabase(this.db, this.config.databaseFile);
      res.json({
        ...status,
        // The hosted allocation is reported honestly: a configured connection
        // string is not the same thing as records living there.
        allocation: this.config.databaseUrl
          ? {
              configured: true,
              recordsInAllocation: false,
              message:
                'A database allocation is configured, but the panel records still live in the local database file.',
            }
          : {
              configured: false,
              recordsInAllocation: false,
              message:
                'No database allocation is configured. The panel records live in the local database file.',
            },
        snapshots: listSnapshotFiles(this.config.dataDir).map((snapshot) => ({
          file: path.basename(snapshot.file),
          createdAt: snapshot.createdAt,
          size: snapshot.size,
        })),
      });
    });

    api.get('/database/export', requirePermission('settings:manage'), (req, res) => {
      const snapshot = exportDatabase(this.db);
      const file = writeSnapshotFile(this.config.dataDir, snapshot);
      this.audit.record({
        actor: this.actor(req),
        action: 'database.export',
        target: path.basename(file),
        metadata: { tables: Object.keys(snapshot.tables).length },
      });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
      res.send(JSON.stringify(snapshot, null, 2));
    });

    api.post('/database/import', requirePermission('settings:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const snapshot = validateSnapshot(request.body?.snapshot ?? request.body);
        // The current state is written to a snapshot first, so an import can
        // always be undone.
        const undo = writeSnapshotFile(this.config.dataDir, exportDatabase(this.db));
        const result = importDatabase(this.db, snapshot);
        this.audit.record({
          actor: this.actor(request),
          action: 'database.import',
          target: snapshot.exportedAt,
          metadata: { ...result, undoSnapshot: path.basename(undo) },
        });
        response.json({ ok: true, ...result, undoSnapshot: path.basename(undo) });
      });
    });

    api.post('/database/recover', requirePermission('settings:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const snapshots = listSnapshotFiles(this.config.dataDir);
        if (snapshots.length === 0) {
          response.status(404).json({
            error: 'not_found',
            message: 'There is no snapshot to recover from yet.',
          });
          return;
        }
        const wanted = request.body?.file ? String(request.body.file) : snapshots[0]!.file;
        const chosen = snapshots.find((snapshot) => path.basename(snapshot.file) === path.basename(wanted));
        if (!chosen) {
          response.status(404).json({
            error: 'not_found',
            message: 'That snapshot was not found.',
          });
          return;
        }
        const snapshot = readSnapshotFile(chosen.file);
        const undo = writeSnapshotFile(this.config.dataDir, exportDatabase(this.db));
        const result = importDatabase(this.db, snapshot);
        this.audit.record({
          actor: this.actor(request),
          action: 'database.recover',
          target: path.basename(chosen.file),
          metadata: { ...result, undoSnapshot: path.basename(undo) },
        });
        response.json({
          ok: true,
          ...result,
          recoveredFrom: path.basename(chosen.file),
          undoSnapshot: path.basename(undo),
        });
      });
    });

    // -- session revocation -------------------------------------------------
    // The owner can cut a staff member off without disabling their account,
    // for a confirmed serious violation.
    api.post('/security/revoke-sessions', requirePermission('resources:lock'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const accountId = String(request.body?.accountId ?? '').trim();
        const account = accountId ? this.accounts.getByAccountId(accountId) : null;
        if (!account) {
          response.status(404).json({
            error: 'not_found',
            message: 'That account was not found.',
          });
          return;
        }
        const sessions = this.sessions.listForUser(account.id);
        for (const session of sessions) this.sessions.revoke(session.id);
        this.audit.record({
          actor: this.actor(request),
          action: 'security.sessions_revoked',
          target: account.username,
          metadata: { revoked: sessions.length, reason: request.body?.reason ?? null },
        });
        response.json({ ok: true, revoked: sessions.length });
      });
    });

    // -- configuration ------------------------------------------------------
    api.get('/config/list', requirePermission('config:view'), (req, res) => {
      res.json({ files: this.configEditor.descriptors.map(file => ({ ...file, restartRequired: file.restartRequired && this.appliedState.changed(file.path) })) });
    });

    api.get('/config/backups', requirePermission('config:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json({ backups: await this.configEditor.backups() });
      });
    });

    api.get('/config/:id', requirePermission('config:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const descriptor = this.resolveDescriptor(String(request.params.id));
        if (!descriptor) {
          response.status(404).json({
            error: 'not_found',
            message: 'That configuration file is not available.',
          });
          return;
        }
        const schema = await this.configEditor.read(descriptor);
        response.json({ ...schema, descriptor: { ...schema.descriptor, restartRequired: descriptor.restartRequired && this.appliedState.changed(descriptor.path) } });
      });
    });

    api.put('/config/:id', requirePermission('config:write'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const descriptor = this.resolveDescriptor(String(request.params.id));
        if (!descriptor) {
          response.status(404).json({
            error: 'not_found',
            message: 'That configuration file is not available.',
          });
          return;
        }
        const values = (request.body?.values ?? {}) as Record<string, string>;
        this.assertResourceUnlocked(descriptor.path, request);
        this.appliedState.beforeChange(descriptor.path);
        const result = await this.configEditor.save(descriptor, values, this.actor(request));
        if (result.changed) {
          this.audit.record({
            actor: this.actor(request),
            action: 'config.update',
            target: descriptor.path,
            metadata: { keys: Object.keys(values) },
          });
        }
        response.json({
          path: descriptor.path,
          restartRequired: result.restartRequired,
          backupPath: result.backupPath,
          warnings: result.warnings,
          changed: result.changed,
        });
      });
    });

    // -- players ------------------------------------------------------------
    api.get('/players', requirePermission('players:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json(await this.players.list());
      });
    });

    api.get('/players/whitelist', requirePermission('players:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json({ entries: await this.players.whitelistEntries() });
      });
    });

    api.get('/players/ops', requirePermission('players:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json({ entries: await this.players.opEntries() });
      });
    });

    api.get('/players/bans', requirePermission('players:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json({ entries: await this.players.banEntries() });
      });
    });

    api.post('/players/announce', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const message = String(request.body?.message ?? '').trim();
        if (!message) {
          response.status(400).json({ error: 'invalid_request', message: 'A message is required.' });
          return;
        }
        this.players.announce(message);
        this.audit.record({
          actor: this.actor(request),
          action: 'players.announce',
          metadata: { message },
        });
        response.json({ ok: true });
      });
    });

    api.post('/players/whitelist', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(req.body?.name ?? '');
        await this.players.moderate('whitelist', name);
        this.players.recordEvent(name, 'whitelist', null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.whitelist', target: name });
        response.json({ ok: true });
      });
    });

    api.delete('/players/whitelist/:name', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.players.moderate('unwhitelist', String(String(req.params.name)));
        this.players.recordEvent(String(String(req.params.name)), 'unwhitelist', null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.unwhitelist', target: String(req.params.name) });
        response.json({ ok: true });
      });
    });

    api.post('/players/ops', requirePermission('players:op'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(req.body?.name ?? '');
        await this.players.moderate('op', name);
        this.players.recordEvent(name, 'op', null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.op', target: name });
        response.json({ ok: true });
      });
    });

    api.delete('/players/ops/:name', requirePermission('players:op'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.players.moderate('deop', String(String(req.params.name)));
        this.players.recordEvent(String(String(req.params.name)), 'deop', null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.deop', target: String(req.params.name) });
        response.json({ ok: true });
      });
    });

    api.get('/players/:name', requirePermission('players:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const list = await this.players.list();
        const player = list.players.find(
          (entry) => entry.name.toLowerCase() === String(String(req.params.name)).toLowerCase(),
        );
        if (!player) {
          response.status(404).json({ error: 'not_found', message: 'That player was not found.' });
          return;
        }
        response.json({ player, history: this.players.history(player.name) });
      });
    });

    api.get('/players/:name/history', requirePermission('players:view'), (req, res) => {
      res.json({ entries: this.players.history(String(String(req.params.name))) });
    });

    api.post('/players/:name/kick', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const reason = String(req.body?.reason ?? '');
        await this.players.moderate('kick', String(String(req.params.name)), { reason });
        this.players.recordEvent(String(String(req.params.name)), 'kick', reason || null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.kick', target: String(req.params.name) });
        response.json({ ok: true });
      });
    });

    api.post('/players/:name/ban', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const reason = String(req.body?.reason ?? '');
        await this.players.moderate('ban', String(String(req.params.name)), { reason });
        this.players.recordEvent(String(String(req.params.name)), 'ban', reason || null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.ban', target: String(req.params.name) });
        response.json({ ok: true });
      });
    });

    api.post('/players/:name/unban', requirePermission('players:moderate'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.players.moderate('unban', String(String(req.params.name)));
        this.players.recordEvent(String(String(req.params.name)), 'unban', null, this.actor(req));
        this.audit.record({ actor: this.actor(req), action: 'players.unban', target: String(req.params.name) });
        response.json({ ok: true });
      });
    });

    // -- backups ------------------------------------------------------------
    api.get('/backups', requirePermission('backups:view'), (req, res) => {
      res.json(this.backups.list());
    });

    api.post('/backups', requirePermission('backups:create'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const backup = await this.backups.create({ origin: 'manual', includesWorlds: true });
        this.audit.record({
          actor: this.actor(request),
          action: 'backups.create',
          target: backup.fileName,
        });
        response.json(backup);
      });
    });

    api.get('/backups/:id/download', requirePermission('backups:view'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const archivePath = this.backups.pathFor(String(String(req.params.id)));
        if (!archivePath) {
          response.status(404).json({ error: 'not_found', message: 'That backup was not found.' });
          return;
        }
        const { createReadStream } = await import('node:fs');
        response.setHeader('Content-Type', 'application/gzip');
        response.setHeader('Content-Disposition', `attachment; filename="${String(req.params.id)}.tar.gz"`);
        createReadStream(archivePath).pipe(response);
      });
    });

    api.post('/backups/:id/restore', requirePermission('backups:restore'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.backups.restore(String(String(req.params.id)));
        this.audit.record({
          actor: this.actor(request),
          action: 'backups.restore',
          target: String(req.params.id),
        });
        response.json({ ok: true });
      });
    });

    api.delete('/backups/:id', requirePermission('backups:create'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        await this.backups.remove(String(String(req.params.id)));
        this.audit.record({
          actor: this.actor(request),
          action: 'backups.delete',
          target: String(req.params.id),
        });
        response.json({ ok: true });
      });
    });

    // -- scheduled tasks ----------------------------------------------------
    api.get('/tasks', requirePermission('tasks:view'), (req, res) => {
      res.json({ tasks: this.scheduler.list() });
    });

    api.get('/tasks/runs', requirePermission('tasks:view'), (req, res) => {
      res.json({ runs: this.scheduler.runs() });
    });

    api.post('/tasks', requirePermission('tasks:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const task = this.scheduler.create({
          name: String(request.body?.name ?? ''),
          type: String(request.body?.type ?? 'backup') as 'backup',
          schedule: String(request.body?.schedule ?? '0 0 * * *'),
          timezone: String(request.body?.timezone ?? this.config.timezone),
          command: request.body?.command ? String(request.body.command) : null,
          warningMinutes: Array.isArray(request.body?.warningMinutes)
            ? request.body.warningMinutes.map(Number).filter(Number.isFinite)
            : [],
        });
        this.audit.record({
          actor: this.actor(request),
          action: 'tasks.create',
          target: task.name,
        });
        response.json(task);
      });
    });

    api.patch('/tasks/:id', requirePermission('tasks:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const task = this.scheduler.update(Number(String(req.params.id)), {
          ...(req.body?.name !== undefined ? { name: String(req.body.name) } : {}),
          ...(req.body?.type !== undefined
            ? { type: String(req.body.type) as 'backup' }
            : {}),
          ...(req.body?.schedule !== undefined ? { schedule: String(req.body.schedule) } : {}),
          ...(req.body?.timezone !== undefined ? { timezone: String(req.body.timezone) } : {}),
          ...(req.body?.enabled !== undefined ? { enabled: req.body.enabled === true } : {}),
          ...(req.body?.command !== undefined
            ? { command: req.body.command === null ? null : String(req.body.command) }
            : {}),
          ...(req.body?.warningMinutes !== undefined
            ? {
                warningMinutes: Array.isArray(req.body.warningMinutes)
                  ? req.body.warningMinutes.map(Number).filter(Number.isFinite)
                  : [],
              }
            : {}),
        });
        if (!task) {
          response.status(404).json({ error: 'not_found', message: 'That task was not found.' });
          return;
        }
        this.audit.record({
          actor: this.actor(req),
          action: 'tasks.update',
          target: task.name,
        });
        response.json(task);
      });
    });

    api.delete('/tasks/:id', requirePermission('tasks:manage'), (req, res) => {
      const removed = this.scheduler.remove(Number(String(req.params.id)));
      if (!removed) {
        res.status(404).json({ error: 'not_found', message: 'That task was not found.' });
        return;
      }
      this.audit.record({ actor: this.actor(req), action: 'tasks.delete', target: String(req.params.id) });
      res.json({ ok: true });
    });

    // -- network ------------------------------------------------------------
    api.get('/network', requirePermission('network:view'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        response.json(await this.network.inspect());
      });
    });

    // -- permissions --------------------------------------------------------
    api.get('/permissions/users', requirePermission('permissions:view'), (req, res) => {
      const ownerAccountId = this.accounts.ownerAccountId();

      res.json({
        users: this.accounts.list().map((account) => ({
          id: account.id,
          accountId: account.accountId,
          username: account.username,
          role: account.role,
          createdAt: account.createdAt,
          lastLoginAt: account.lastLoginAt,
          disabled: account.disabled,
          minecraftUuid: account.minecraftUuid,
          autoOp: account.autoOp,
          isOwner: account.accountId === ownerAccountId,
          permissions: effectivePermissions(account.role, account.sections),
          sections: account.sections,
        })),
        assignableRoles: assignableRoles(req.authUser!.role),
        ownerAccountId,
        sections: SECTIONS,
      });
    });

    api.post('/permissions/users', requirePermission('permissions:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const username = String(request.body?.username ?? '').trim();
        const password = String(request.body?.password ?? '');
        const role = String(request.body?.role ?? 'moderator') as Role;

        if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'The username must be 3 to 32 letters, digits, dots, dashes or underscores.',
          });
          return;
        }
        if (password.length < 12) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'The password must be at least 12 characters long.',
          });
          return;
        }
        if (!canAssignRole(this.actorRole(request), role)) {
          response.status(403).json({
            error: 'forbidden',
            message: 'Your role cannot assign that role.',
          });
          return;
        }

        const passwordHash = await hashPassword(password);
        const clash = this.accounts.getByUsername(username);
        if (clash) {
          response.status(409).json({
            error: 'username_taken',
            message: 'That username is already in use.',
          });
          return;
        }
        const created = this.accounts.create({ username, passwordHash, role });

        // An explicit section list narrows what the account may reach. An
        // empty list keeps the role's own defaults.
        if (request.body?.sections !== undefined) {
          this.accounts.setSections(created.id, this.parseRequestedSections(request.body.sections));
        }

        this.audit.record({
          actor: this.actor(request),
          action: 'users.create',
          target: username,
          metadata: { role, accountId: created.accountId },
        });
        response.status(201).json({ ok: true, accountId: created.accountId });
      });
    });

    api.patch('/permissions/users/:id', requirePermission('permissions:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const id = Number(request.params.id);
        const existing = this.accounts.get(id);
        if (!existing) {
          response.status(404).json({ error: 'not_found', message: 'That user was not found.' });
          return;
        }

        if (request.body?.username !== undefined) {
          const username = String(request.body.username).trim();
          if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The username must be 3 to 32 letters, digits, dots, dashes or underscores.',
            });
            return;
          }
          const clash = this.accounts.getByUsername(username);
          if (clash && clash.id !== id) {
            response.status(409).json({
              error: 'username_taken',
              message: 'That username is already in use.',
            });
            return;
          }
          this.accounts.rename(id, username);
        }

        if (request.body?.role !== undefined) {
          const role = String(request.body.role) as Role;
          if (!canAssignRole(this.actorRole(request), role)) {
            response.status(403).json({
              error: 'forbidden',
              message: 'Your role cannot assign that role.',
            });
            return;
          }
          // The owner account keeps its ownership binding whatever role it
          // holds, but the role itself may be changed by the owner.
          this.accounts.setRole(id, role);
        }

        if (request.body?.sections !== undefined) {
          const sections = this.parseRequestedSections(request.body.sections);
          this.accounts.setSections(id, sections);
          this.audit.record({
            actor: this.actor(request),
            action: 'users.sections_changed',
            target: existing.username,
            metadata: { sections },
          });
        }

        if (request.body?.password !== undefined) {
          const password = String(request.body.password);
          if (password.length < 12) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The password must be at least 12 characters long.',
            });
            return;
          }
          const passwordHash = await hashPassword(password);
          this.accounts.setPasswordHash(id, passwordHash);
          // A password change invalidates every existing session.
          this.sessions.revokeAllForUser(id);
        }

        if (request.body?.disabled !== undefined) {
          const disabled = request.body.disabled === true;
          if (id === request.authUser!.id) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'You cannot disable your own account.',
            });
            return;
          }
          this.accounts.setDisabled(id, disabled);
          // Disabling takes effect immediately.
          if (disabled) this.sessions.revokeAllForUser(id);
        }

        if (request.body?.minecraftName !== undefined || request.body?.autoOp !== undefined) {
          const name =
            request.body?.minecraftName === undefined
              ? null
              : String(request.body.minecraftName).trim() || null;
          const uuid = name ? this.minecraftManagement.resolveUuid(name) : null;
          if (name && !uuid) {
            response.status(409).json({
              error: 'not_verified',
              message:
                `The server has no UUID for ${name} yet. The player has to join the server once, ` +
                'so the server can record their identity.',
            });
            return;
          }
          this.accounts.setMinecraftIdentity(id, {
            name,
            uuid,
            autoOp: request.body?.autoOp === true,
          });
        }

        this.audit.record({
          actor: this.actor(request),
          action: 'users.update',
          target: existing.username,
        });
        response.json({ ok: true });
      });
    });

    /**
     * Enables or disables an account.
     *
     * Disabling keeps the account and its audit trail but blocks sign-in and
     * revokes the sessions it holds.
     */
    api.post('/permissions/users/:id/:state', requirePermission('permissions:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const id = Number(request.params.id);
        const state = String(request.params.state);
        if (state !== 'enable' && state !== 'disable') {
          response.status(400).json({ error: 'invalid_request', message: 'Unknown account state.' });
          return;
        }
        const existing = this.accounts.get(id);
        if (!existing) {
          response.status(404).json({ error: 'not_found', message: 'That user was not found.' });
          return;
        }
        if (id === request.authUser!.id && state === 'disable') {
          response.status(400).json({
            error: 'invalid_request',
            message: 'You cannot disable your own account.',
          });
          return;
        }

        this.accounts.setDisabled(id, state === 'disable');
        if (state === 'disable') this.sessions.revokeAllForUser(id);
        this.audit.record({
          actor: this.actor(request),
          action: state === 'disable' ? 'users.disable' : 'users.enable',
          target: existing.username,
        });
        response.json({ ok: true });
      });
    });

    api.delete('/permissions/users/:id', requirePermission('permissions:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const id = Number(request.params.id);
        if (id === req.authUser!.id) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'You cannot delete your own account.',
          });
          return;
        }
        const existing = this.db.prepare('SELECT username FROM users WHERE id = ?').get(id) as
          | { username: string }
          | undefined;
        if (!existing) {
          response.status(404).json({ error: 'not_found', message: 'That user was not found.' });
          return;
        }
        this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
        this.audit.record({
          actor: this.actor(request),
          action: 'users.delete',
          target: existing.username,
        });
        response.json({ ok: true });
      });
    });

    // -- minecraft management ----------------------------------------------
    api.get('/minecraft/management', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (_request, response) => {
        const owner = this.accounts.owner();
        const muteProvider = this.minecraftManagement.muteProvider();
        response.json({
          motd: this.minecraftManagement.motd(),
          liveMotd: await this.minecraftManagement.liveMotd(),
          ops: this.minecraftManagement.opEntries(),
          muteProvider: muteProvider?.name ?? null,
          serverIcon: fs.existsSync(path.join(this.config.serverDir, 'server-icon.png')),
          publicHost: this.config.publicHost,
          publicPort: this.config.publicPort,
          publicIp: this.config.publicIp || null,
          address: this.config.publicIp
            ? `${this.config.publicIp}:${this.config.publicPort}`
            : `${this.config.publicHost}:${this.config.publicPort}`,
          owner: owner
            ? {
                accountId: owner.accountId,
                username: owner.username,
                minecraftUuid: owner.minecraftUuid,
                autoOp: owner.autoOp,
              }
            : null,
        });
      });
    });

    api.put('/minecraft/motd', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const motd = String(request.body?.motd ?? '').trim();
        if (!motd) {
          response.status(400).json({ error: 'invalid_request', message: 'The MOTD cannot be empty.' });
          return;
        }
        if (motd.length > 200) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'The MOTD must be 200 characters or fewer.',
          });
          return;
        }
        const result = this.minecraftManagement.setMotd(motd);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.motd_updated',
          target: motd,
        });
        response.json({ ok: true, ...result });
      });
    });

    api.get('/minecraft/inventory/:name', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(request.params.name).trim();
        if (!name) {
          response.status(400).json({ error: 'invalid_request', message: 'A player name is required.' });
          return;
        }
        const inventory = await this.minecraftManagement.inventory(name);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.inventory_viewed',
          target: name,
        });
        response.json(inventory);
      });
    });

    api.post('/minecraft/inventory/:name/wipe', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(request.params.name).trim();
        const confirmed = request.body?.confirm === true;
        if (!confirmed) {
          response.status(400).json({
            error: 'confirmation_required',
            message: 'The inventory wipe needs an explicit confirmation.',
          });
          return;
        }
        const result = await this.minecraftManagement.wipeInventory(name, confirmed);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.inventory_wiped',
          target: name,
        });
        response.json({ ok: true, message: result });
      });
    });

    api.post('/minecraft/ops/:name', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(request.params.name).trim();
        const uuid = this.minecraftManagement.resolveUuid(name);
        if (!uuid) {
          response.status(409).json({
            error: 'not_verified',
            message:
              `The server has no UUID for ${name} yet. The player has to join the server once ` +
              'so the server can record their identity.',
          });
          return;
        }
        const level = Number(request.body?.level ?? 4);
        this.minecraftManagement.setOpEntry({ uuid, name, level }, true);
        // Apply it right away as well; the file is read again at startup.
        await this.minecraftManagement.runCommand(`op ${name}`);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.op_added',
          target: name,
          metadata: { uuid, level },
        });
        response.json({ ok: true, ops: this.minecraftManagement.opEntries() });
      });
    });

    api.delete('/minecraft/ops/:name', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(request.params.name).trim();
        const existing = this.minecraftManagement
          .opEntries()
          .find((entry) => entry.name.toLowerCase() === name.toLowerCase());
        if (!existing) {
          response.status(404).json({ error: 'not_found', message: 'That player is not an operator.' });
          return;
        }
        this.minecraftManagement.setOpEntry(existing, false);
        await this.minecraftManagement.runCommand(`deop ${name}`);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.op_removed',
          target: name,
        });
        response.json({ ok: true, ops: this.minecraftManagement.opEntries() });
      });
    });

    api.post('/minecraft/ipban', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const ip = String(request.body?.ip ?? '').trim();
        const reason = String(request.body?.reason ?? '').trim();
        if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'That does not look like an IP address.',
          });
          return;
        }
        const result = await this.minecraftManagement.ipBan(ip, reason);
        this.audit.record({
          actor: this.actor(request),
          action: 'minecraft.ip_banned',
          target: ip,
          metadata: { reason },
        });
        response.json({ ok: true, message: result });
      });
    });

    api.post('/minecraft/mute/:name', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const name = String(request.params.name).trim();
        const reason = String(request.body?.reason ?? '').trim();
        const result = await this.minecraftManagement.mute(name, reason);
        this.audit.record({
          actor: this.actor(request),
          action: result.muted ? 'minecraft.muted' : 'minecraft.mute_unavailable',
          target: name,
        });
        response.status(result.muted ? 200 : 409).json({
          ok: result.muted,
          message: result.message,
        });
      });
    });

    /**
     * Turns automatic operator rights for the owner on or off.
     *
     * The operator entry is written with the owner's verified Minecraft
     * UUID, so the rights follow the account and not the name.
     */
    api.put('/minecraft/auto-op', requirePermission('minecraft:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const owner = this.accounts.owner();
        if (!owner) {
          response.status(404).json({ error: 'not_found', message: 'No owner account was found.' });
          return;
        }

        const enabled = request.body?.enabled === true;
        const playerName =
          request.body?.playerName === undefined
            ? owner.minecraftUuid
              ? (this.minecraftManagement.opEntries().find((entry) => entry.uuid === owner.minecraftUuid)?.name ?? null)
              : null
            : String(request.body.playerName).trim() || null;

        let uuid = owner.minecraftUuid;
        if (enabled) {
          if (!playerName) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'A Minecraft name is needed to give the owner operator rights.',
            });
            return;
          }
          uuid = this.minecraftManagement.resolveUuid(playerName);
          if (!uuid) {
            response.status(409).json({
              error: 'not_verified',
              message:
                `The server has no UUID for ${playerName} yet. The player has to join the server ` +
                'once so the server can record their identity.',
            });
            return;
          }
        }

        this.accounts.setMinecraftIdentity(owner.id, {
          name: playerName,
          uuid,
          autoOp: enabled,
        });

        if (enabled && uuid && playerName) {
          this.minecraftManagement.setOpEntry({ uuid, name: playerName, level: 4 }, true);
          await this.minecraftManagement.runCommand(`op ${playerName}`);
        } else if (!enabled && owner.minecraftUuid) {
          const existing = this.minecraftManagement
            .opEntries()
            .find((entry) => entry.uuid === owner.minecraftUuid);
          if (existing) {
            this.minecraftManagement.setOpEntry(existing, false);
            if (playerName) await this.minecraftManagement.runCommand(`deop ${playerName}`);
          }
        }

        this.audit.record({
          actor: this.actor(request),
          action: enabled ? 'minecraft.auto_op_enabled' : 'minecraft.auto_op_disabled',
          target: playerName ?? owner.username,
        });
        response.json({
          ok: true,
          enabled,
          playerName,
          uuid,
          ops: this.minecraftManagement.opEntries(),
        });
      });
    });

    api.put(
      '/minecraft/icon',
      requirePermission('minecraft:manage'),
      this.upload.single('file'),
      (req, res) => {
        void this.handler(req, res, async (request, response) => {
          const file = (request as Request & { file?: { originalname: string; buffer: Buffer; size: number } })
            .file;
          if (!file) {
            response.status(400).json({ error: 'invalid_request', message: 'No file was uploaded.' });
            return;
          }
          if (!file.originalname.toLowerCase().endsWith('.png')) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The server icon must be a PNG file.',
            });
            return;
          }
          if (file.size > 1024 * 1024) {
            response.status(400).json({
              error: 'invalid_request',
              message: 'The server icon must be smaller than 1 MB.',
            });
            return;
          }
          const target = path.join(this.config.serverDir, 'server-icon.png');
          fs.writeFileSync(target, file.buffer);
          this.audit.record({
            actor: this.actor(request),
            action: 'minecraft.icon_updated',
            target: 'server-icon.png',
          });
          response.json({ ok: true, restartRequired: true });
        });
      },
    );

    api.delete('/minecraft/icon', requirePermission('minecraft:manage'), (req, res) => {
      const target = path.join(this.config.serverDir, 'server-icon.png');
      if (fs.existsSync(target)) fs.rmSync(target);
      this.audit.record({ actor: this.actor(req), action: 'minecraft.icon_removed' });
      res.json({ ok: true });
    });

    // -- branding ------------------------------------------------------------
    api.get('/brand', (_req, res) => {
      const youtube = process.env.KINGDACTYL_CREATOR_YOUTUBE_URL ?? '';
      res.json({
        logo: this.brandLogo(),
        panelName: 'KingDactyl',
        youtube: /^https:\/\/(?:www\.)?youtube\.com\/(?:@|channel\/)[a-zA-Z0-9_-]+\/?$/.test(youtube) ? youtube : null,
      });
    });

    // Serves the uploaded logo. Only the file name is accepted, so the
    // request can never reach outside the brand directory.
    api.get('/brand/logo/:file', (req, res) => {
      const name = path.basename(String(req.params.file));
      const file = path.join(this.config.dataDir, 'brand', name);
      if (!name.startsWith('logo') || !fs.existsSync(file)) {
        res.status(404).json({ error: 'not_found', message: 'No logo was uploaded.' });
        return;
      }
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
      res.sendFile(file);
    });

    api.put('/brand/logo', requirePermission('settings:manage'), this.upload.single('file'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const file = (request as Request & { file?: { originalname: string; buffer: Buffer; size: number } })
          .file;
        if (!file) {
          response.status(400).json({ error: 'invalid_request', message: 'No file was uploaded.' });
          return;
        }
        const extension = path.extname(file.originalname).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.svg'].includes(extension)) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'The logo must be a PNG, JPEG, WEBP or SVG file.',
          });
          return;
        }
        if (file.size > 2 * 1024 * 1024) {
          response.status(400).json({
            error: 'invalid_request',
            message: 'The logo must be smaller than 2 MB.',
          });
          return;
        }
        const directory = path.join(this.config.dataDir, 'brand');
        fs.mkdirSync(directory, { recursive: true });
        for (const old of fs.existsSync(directory) ? fs.readdirSync(directory) : []) {
          fs.rmSync(path.join(directory, old), { force: true });
        }
        fs.writeFileSync(path.join(directory, `logo${extension}`), file.buffer);
        this.audit.record({ actor: this.actor(request), action: 'brand.logo_updated' });
        response.json({ ok: true, logo: this.brandLogo() });
      });
    });

    api.delete('/brand/logo', requirePermission('settings:manage'), (req, res) => {
      const directory = path.join(this.config.dataDir, 'brand');
      if (fs.existsSync(directory)) {
        for (const old of fs.readdirSync(directory)) {
          fs.rmSync(path.join(directory, old), { force: true });
        }
      }
      this.audit.record({ actor: this.actor(req), action: 'brand.logo_removed' });
      res.json({ ok: true, logo: null });
    });

    // -- audit --------------------------------------------------------------
    api.get('/audit', requirePermission('audit:view'), (req, res) => {
      const page = Math.max(1, Number(req.query.page ?? 1) || 1);
      const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? 50) || 50));
      const result = this.audit.list({
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(req.query.actor ? { actor: String(req.query.actor) } : {}),
        ...(req.query.action ? { action: String(req.query.action) } : {}),
      });
      res.json({
        items: result.items,
        total: result.total,
        page,
        pageSize,
      });
    });

    // -- settings -----------------------------------------------------------
    api.get('/settings', requirePermission('settings:view'), (req, res) => {
      res.json({
        publicHost: this.config.publicHost,
        publicPort: this.config.publicPort,
        publicIp: this.config.publicIp || null,
        serverDir: this.config.serverDir,
        timezone: this.config.timezone,
        backupRetentionDays: this.config.backupRetentionDays,
        backupMaxBytes: this.config.backupMaxBytes,
        sessionHours: this.config.sessionHours,
        curseforgeConfigured: this.plugins.curseforgeAvailable,
        modrinthUserAgent: this.config.modrinthUserAgent,
      });
    });

    api.put('/settings', requirePermission('settings:manage'), (req, res) => {
      void this.handler(req, res, async (request, response) => {
        const updates = (request.body ?? {}) as Record<string, string>;
        const allowed = new Set([
          'publicHost',
          'publicPort',
          'timezone',
          'backupRetentionDays',
          'backupMaxBytes',
          'sessionHours',
        ]);

        for (const [key, value] of Object.entries(updates)) {
          if (!allowed.has(key)) continue;
          this.db
            .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run(key, String(value));
        }

        this.audit.record({
          actor: this.actor(request),
          action: 'settings.update',
          metadata: { keys: Object.keys(updates).filter((key) => allowed.has(key)) },
        });
        response.json({ ok: true });
      });
    });

    // Mount the API router once every route has been registered.
    this.app.use('/api', api);

    // -- 404 and error handling --------------------------------------------
    this.app.use('/api', (req, res) => {
      res.status(404).json({ error: 'not_found', message: 'That endpoint does not exist.' });
    });

    this.app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
      this.handleError(error, res);
    });
  }

  private actorRole(req: Request): Role {
    return req.authUser?.role ?? 'moderator';
  }

  /**
   * Reads a query parameter as a string.
   *
   * Express types a query value as `string | string[] | undefined`, so a
   * repeated parameter arrives as an array. The first value is used.
   */
  private queryString(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      const first = value.find((entry) => typeof entry === 'string');
      return typeof first === 'string' ? first : undefined;
    }
    return undefined;
  }

  /**
   * Finds a configuration descriptor by its route id.
   *
   * Every descriptor carries an explicit id such as `server-properties`,
   * so the lookup never has to guess from the file name.
   */
  private resolveDescriptor(id: string): ConfigFileDescriptor | undefined {
    const wanted = id.toLowerCase();
    const descriptors = this.configEditor.descriptors;
    return (
      descriptors.find((descriptor) => descriptor.id.toLowerCase() === wanted) ??
      descriptors.find((descriptor) => descriptor.path.toLowerCase() === wanted)
    );
  }

  /**
   * The URL of the uploaded panel logo, or null when none was uploaded.
   *
   * The logo lives in the panel's data directory, so it survives a restart
   * and is served without touching the web build.
   */
  private brandLogo(): string | null {
    const directory = path.join(this.config.dataDir, 'brand');
    if (!fs.existsSync(directory)) return null;
    const file = fs.readdirSync(directory).find((name) => name.startsWith('logo'));
    return file ? `/api/brand/logo/${file}` : null;
  }

  /** Builds the server status, reading real values where possible. */
  private async buildStatus(): Promise<Record<string, unknown>> {
    const playerCount = await this.monitor.playerCount();
    const maxPlayers = await this.readMaxPlayers();
    const motd = await this.readMotd();
    const status = this.monitor.status(maxPlayers, motd);

    return {
      ...status,
      playerCount,
      maxPlayers,
    };
  }

  /** Reads `motd` from server.properties. */
  private async readMotd(): Promise<string | null> {
    try {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      const raw = await fs.readFile(path.join(this.config.serverDir, 'server.properties'), 'utf8');
      const match = /^motd=(.*)$/m.exec(raw);
      const motd = match?.[1]?.trim() ?? '';
      return motd.length > 0 ? motd : null;
    } catch {
      return null;
    }
  }

  /** Reads `max-players` from server.properties. */
  private async readMaxPlayers(): Promise<number | null> {
    try {
      const fs = await import('node:fs/promises');
      const path = await import('node:path');
      const raw = await fs.readFile(path.join(this.config.serverDir, 'server.properties'), 'utf8');
      const match = /^max-players=(\d+)$/m.exec(raw);
      return match ? Number.parseInt(match[1]!, 10) : null;
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // WebSocket
  // -------------------------------------------------------------------------

  private issues: import('./contract.js').StartupIssue[] = [];

  private registerSocket(): void {
    this.io = new SocketServer(this.httpServer!, {
      path: '/socket.io',
      // The session cookie authenticates the handshake.
      cookie: { name: 'kingdactyl_session', httpOnly: true, sameSite: 'strict' },
      cors: { origin: false },
      allowRequest: (req, done) => {
        const origin=req.headers.origin;
        if(!origin){done(null,true);return;}
        try {
          const expected=this.config.panelUrl ? new URL(this.config.panelUrl).origin : `http://${req.headers.host}`;
          done(null,new URL(origin).origin===expected);
        } catch {done(null,false);}
      },
    });

    this.io.use((socket, next) => {
      const cookies = parseCookies(socket.handshake.headers.cookie ?? '');
      const resolved = this.sessions.resolve(cookies.kingdactyl_session);
      if (!resolved) {
        next(new Error('unauthorized'));
        return;
      }
      if (!effectivePermissions(resolved.user.role, resolved.user.sections).includes('server:view')) { next(new Error('forbidden')); return; }
      socket.data.user = resolved.user;
      socket.data.sessionId = resolved.sessionId;
      next();
    });

    const authorized = (socket: import('socket.io').Socket, permission: Permission): boolean => {
      const token = parseCookies(socket.handshake.headers.cookie ?? '').kingdactyl_session;
      const current = this.sessions.resolve(token);
      if (!current) { socket.disconnect(true); return false; }
      return effectivePermissions(current.user.role, current.user.sections).includes(permission);
    };
    const broadcast = (permission: Permission, event: string, data: unknown): void => {
      for (const socket of this.io?.sockets.sockets.values() ?? []) {
        if (authorized(socket, permission)) socket.emit(event, data);
      }
    };
    this.io.on('connection', (socket) => {
      socket.use(([event], next) => {
        const permission: Permission = event === 'console:command' ? 'server:command' : 'server:console';
        if (!authorized(socket, permission)) { next(new Error('forbidden')); return; }
        if (!this.apiLimiter.check(`socket:${socket.data.sessionId}`).allowed) {next(new Error('rate_limited'));return;}
        next();
      });
      this.sessions.touch(socket.data.sessionId as string);

      // Send the recent console history so a reconnecting client is
      // immediately in sync.
      if (authorized(socket, 'server:console')) socket.emit('console:history', {
        lines: this.controller.getLines({ limit: 500 }),
      });
      socket.emit('server:state', this.controller.currentState);

      socket.on('console:command', (payload: { command?: string }) => {
        const command = String(payload?.command ?? '').trim();
        if (!command || command.length > 2048 || /[\r\n\0]/.test(command)) return;
        try {
          this.controller.sendCommand(command);
          this.audit.record({actor:socket.data.user.username,action:'console.command',target:'minecraft'});
        } catch {
          // The server is offline; the client shows the state already.
        }
      });

      socket.on('console:query', (payload: { after?: number; limit?: number; filter?: string }) => {
        socket.emit('console:history', {
          lines: this.controller.getLines({
            ...(payload?.after !== undefined ? { after: payload.after } : {}),
            limit: payload?.limit ?? 500,
            ...(payload?.filter ? { filter: payload.filter } : {}),
          }),
        });
      });
    });

    this.controller.on('line', (line) => {
      broadcast('server:console', 'console:line', line);
    });

    this.controller.on('state', (state) => {
      broadcast('server:view', 'server:state', state);
    });

    this.controller.on('issue', (issue) => {
      this.issues.unshift(issue);
      this.issues = this.issues.slice(0, 50);
      broadcast('server:console', 'issue', issue);
    });

    // Push a performance sample to every connected client.
    this.socketTimer = setInterval(() => {
      for (const socket of this.io?.sockets.sockets.values() ?? []) authorized(socket, 'server:view');
      void this.monitor.sample().then((snapshot) => {
        broadcast('performance:view', 'metrics', snapshot);
      });
    }, this.config.metricsIntervalMs).unref?.();
  }
}

/** Parses a Cookie header into a plain object. */
function parseCookies(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) { try { cookies[name] = decodeURIComponent(value); } catch { /* malformed cookies do not authenticate */ } }
  }
  return cookies;
}
