import { spawn, execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ConsoleLine, ConsoleStream, ServerState, StartupIssue } from '../contract.js';
import { stripAnsi } from './console-parse.js';
import type { Config } from '../config.js';

/**
 * Owns the Minecraft server process.
 *
 * The controller is the only thing that spawns the JVM. It keeps the
 * process's stdin open so console commands reach the server, buffers stdout
 * and stderr for the live console, and guarantees a single instance by
 * tracking the child handle and refusing to start a second one.
 */
export interface MinecraftControllerEvents {
  line: (line: ConsoleLine) => void;
  state: (state: ServerState) => void;
  issue: (issue: StartupIssue) => void;
  exit: (code: number | null, signal: NodeJS.Signals | null) => void;
}

export interface ControllerOptions {
  config: Config;
  /** Persists console lines so history survives a panel restart. */
  logFile?: string;
}

/**
 * Patterns that indicate the server failed to start or hit a fatal error.
 * These are surfaced in the console so an operator sees them without
 * reading the entire log.
 */
const STARTUP_ERROR_PATTERNS: { pattern: RegExp; severity: 'error' | 'warning'; message: string }[] = [
  {
    pattern: /Failed to bind to port|ERROR.*Address already in use/i,
    severity: 'error',
    message: 'The server could not bind to its port. Another process may already be using it.',
  },
  {
    pattern: /Unsupported Java version|Incompatible server version|Java version .* is not supported/i,
    severity: 'error',
    message: 'The Java runtime is too old or too new for this server build.',
  },
  {
    pattern: /OutOfMemoryError|Java heap space/i,
    severity: 'error',
    message: 'The JVM ran out of memory. Increase the heap allocation.',
  },
  {
    pattern: /^\[.*\] (WARN|WARNING).*?(Unknown|legacy|could not|Could not)/i,
    severity: 'warning',
    message: 'The server logged a warning during startup.',
  },
  {
    pattern: /Could not load plugin|Failed to load plugin|Could not enable plugin/i,
    severity: 'error',
    message: 'A plugin failed to load. Check the plugin folder and server logs.',
  },
  {
    pattern: /Ambiguity between arguments|Ambiguity in|ambiguous/i,
    severity: 'warning',
    message: 'A plugin produced ambiguous command arguments.',
  },
];

const SHUTDOWN_GRACE_MS = 30_000;

/**
 * Lines written before the internal marker existed can still be recognised
 * from the panel's own polling commands. They are marked as internal when
 * the history is restored so the console does not show stale poll noise.
 * Nothing is deleted: the "Show panel checks" toggle brings them back.
 */
const LEGACY_INTERNAL_PATTERNS: RegExp[] = [
  /^> (list|tps|mspt)$/,
  /There are \d+ of a max of \d+ players online/,
  /TPS from last/,
  /Server tick times/,
  /◴ /,
];

export class MinecraftController extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private state: ServerState = 'offline';
  private seq = 0;
  private readonly buffer: ConsoleLine[] = [];
  private lineRemainder = '';
  private startedAt: number | null = null;
  private stopping = false;
  private startPending = false;
  private processLock: string | null = null;
  private offlineMaintenance = false;

  async runOfflineMaintenance<T>(operation: () => Promise<T>): Promise<T> {
    if (this.offlineMaintenance || this.startPending || !['offline', 'crashed'].includes(this.state)) {
      throw new Error('Stop Minecraft and wait for other maintenance operations first.');
    }
    const value = JSON.stringify({panelPid:process.pid,nonce:randomUUID(),at:Date.now(),operation:'maintenance'});
    fs.writeFileSync(path.join(this.options.config.serverDir,'.kingdactyl-process.lock'),value,{flag:'wx',mode:0o600});
    this.processLock = value;
    this.offlineMaintenance = true;
    try { return await operation(); } finally { this.offlineMaintenance = false;this.releaseProcessLock(); }
  }

  prepareReplacementDirectory(directory: string): void {
    if (!this.offlineMaintenance || !this.processLock) throw new Error('No active maintenance guard.');
    fs.writeFileSync(path.join(directory,'.kingdactyl-process.lock'),this.processLock,{flag:'wx',mode:0o600});
  }

  private releaseProcessLock(): void {
    if (!this.processLock) return;
    const lock = path.join(this.options.config.serverDir, '.kingdactyl-process.lock');
    try { if (fs.readFileSync(lock,'utf8') === this.processLock) fs.unlinkSync(lock); } catch { /* Manual recovery may be required after a host failure. */ }
    this.processLock = null;
  }
  private lastExitCode: number | null = null;

  /** Until this time the lines that arrive belong to an internal command. */
  private internalUntil = 0;

  /** Samples of the JVM's own reported CPU time, used to compute usage. */
  private lastCpuTime = 0;
  private lastCpuSampleAt = 0;

  constructor(private readonly options: ControllerOptions) {
    super();
    if (options.logFile) {
      fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
    }
  }

  get currentState(): ServerState {
    return this.state;
  }

  get processId(): number | null {
    return this.child?.pid ?? null;
  }

  get uptimeMs(): number | null {
    if (this.state !== 'online' || this.startedAt === null) return null;
    return Date.now() - this.startedAt;
  }

  /**
   * Reads the JVM's CPU time from /proc.
   * Returns null on platforms without procfs, rather than guessing.
   */
  readCpuTimeSeconds(): number | null {
    const pid = this.processId;
    if (!pid) return null;
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      // utime and stime are fields 14 and 15 after the (comm) field.
      const afterComm = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const utime = Number.parseInt(afterComm[11] ?? '', 10);
      const stime = Number.parseInt(afterComm[12] ?? '', 10);
      if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
      const clockTicks = 100; // Linux USER_HZ
      return (utime + stime) / clockTicks;
    } catch {
      return null;
    }
  }

  /** Resident set size of the JVM in bytes, or null when unavailable. */
  readMemoryBytes(): number | null {
    const pid = this.processId;
    if (!pid) return null;
    try {
      const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
      const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status);
      if (!match) return null;
      return Number.parseInt(match[1]!, 10) * 1024;
    } catch {
      return null;
    }
  }

  /**
   * CPU usage of the Minecraft process as a percentage of a single core,
   * measured between two samples. Null when it cannot be measured.
   */
  sampleCpuPercent(): number | null {
    const cpuTime = this.readCpuTimeSeconds();
    if (cpuTime === null) return null;
    const now = Date.now();

    if (this.lastCpuSampleAt === 0) {
      this.lastCpuTime = cpuTime;
      this.lastCpuSampleAt = now;
      return null;
    }

    const elapsedMs = now - this.lastCpuSampleAt;
    if (elapsedMs < 100) return null;

    const cpuDelta = cpuTime - this.lastCpuTime;
    this.lastCpuTime = cpuTime;
    this.lastCpuSampleAt = now;

    if (cpuDelta < 0) return null;
    return (cpuDelta / (elapsedMs / 1000)) * 100;
  }

  /** Lines currently held in the console buffer, oldest first. */
  getLines(options: { after?: number; limit?: number; filter?: string }): ConsoleLine[] {
    let lines = this.buffer;
    if (options.after !== undefined) {
      lines = lines.filter((line) => line.seq > options.after!);
    }
    if (options.filter) {
      const needle = options.filter.toLowerCase();
      lines = lines.filter((line) => line.text.toLowerCase().includes(needle));
    }
    if (options.limit !== undefined && lines.length > options.limit) {
      lines = lines.slice(lines.length - options.limit);
    }
    return lines;
  }

  /** Clears the in-memory console buffer. */
  clearConsole(): void {
    this.buffer.length = 0;
    this.emit('line', {
      seq: ++this.seq,
      at: Date.now(),
      stream: 'system',
      text: 'Console cleared by operator.',
    });
  }

  /**
   * Finds the process that already holds the Minecraft port.
   *
   * The result says whether the port is taken at all and, when that can be
   * determined, which process holds it.
   */
  private async portOwner(): Promise<{ occupied: boolean; pid: number | null }> {
    const { config } = this.options;
    const port = this.serverPort();
    if (!port) return { occupied: false, pid: null };

    const net = await import('node:net');
    return new Promise<{ occupied: boolean; pid: number | null }>((resolve) => {
      const socket = net.createConnection({ host: '127.0.0.1', port });
      const done = (occupied: boolean): void => {
        socket.destroy();
        resolve({ occupied, pid: occupied ? this.pidOnPort(port) : null });
      };
      socket.setTimeout(2000);
      socket.on('connect', () => done(true));
      socket.on('timeout', () => done(false));
      socket.on('error', () => done(false));
    });
  }

  /** The port the Minecraft server listens on, read from server.properties. */
  private serverPort(): number | null {
    try {
      const properties = fs.readFileSync(path.join(this.options.config.serverDir, 'server.properties'), 'utf8');
      const match = /^server-port\s*=\s*(\d+)/m.exec(properties);
      return match?.[1] ? Number.parseInt(match[1], 10) : null;
    } catch {
      return null;
    }
  }

  /** Reads the process id that listens on a port from the process table. */
  private pidOnPort(port: number): number | null {
    try {
      
      const output = execFileSync('ss', ['-ltnp', `sport = :${port}`], { encoding: 'utf8' });
      const match = /pid=(\d+)/.exec(output);
      return match?.[1] ? Number.parseInt(match[1], 10) : null;
    } catch {
      return null;
    }
  }

  /**
   * Starts the Minecraft server.
   *
   * Refuses to start when a process is already running, so a second panel
   * instance cannot create a duplicate server.
   */
  async start(): Promise<void> {
    if (this.offlineMaintenance) throw new Error('Minecraft has an active backup or restoration operation.');
    if (this.startPending) throw new Error('Minecraft startup is already pending.');
    this.startPending = true;
    try {
      const value=JSON.stringify({panelPid:process.pid,nonce:randomUUID(),at:Date.now()});
      try { fs.writeFileSync(path.join(this.options.config.serverDir,'.kingdactyl-process.lock'),value,{flag:'wx',mode:0o600}); }
      catch { throw new Error('Minecraft directory is missing or locked. Verify no other panel/server process is using it before manually recovering a stale .kingdactyl-process.lock.'); }
      this.processLock=value;
      await this.startExclusive();
    } finally { this.startPending = false; if(!this.child)this.releaseProcessLock(); }
  }

  private async startExclusive(): Promise<void> {
    if (this.child) {
      throw new Error('The Minecraft server is already running.');
    }

    const { config } = this.options;
    const jarPath = path.join(config.serverDir, config.jarName);
    if (!fs.existsSync(jarPath)) {
      throw new Error(
        `Server jar not found at ${jarPath}. Set KINGDACTYL_JAR or place the jar in the server directory.`,
      );
    }

    // A Minecraft server that the panel does not own — for example one left
    // behind by the hosting panel — must never be started a second time.
    const occupiedBy = await this.portOwner();
    if (occupiedBy.occupied) {
      throw new Error(
        `Port ${config.publicPort} is already in use by another process` +
          `${occupiedBy.pid === null ? '' : ` (pid ${occupiedBy.pid})`}. ` +
          'Stop that process before starting the server from the panel.',
      );
    }

    this.stopping = false;
    this.setState('starting');

    const args = [...config.javaMemory, ...config.javaArgs, '-jar', config.jarName, 'nogui'];
    const javaBin = this.resolveJavaBinary();

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(javaBin, args, {
        cwd: config.serverWorkingDir,
        env: {
          ...process.env,
          // The server must believe it owns its terminal so it shuts down
          // cleanly when it receives "stop" on stdin.
          TERM: 'xterm-256color',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.setState('offline');
      throw new Error(
        `Failed to launch Java: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.child = child;
    this.startedAt = Date.now();
    this.lastCpuSampleAt = 0;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => this.consume(chunk, 'stdout'));
    child.stderr.on('data', (chunk: string) => this.consume(chunk, 'stderr'));

    child.on('error', (error) => {
      this.releaseProcessLock();
      this.push('system', `Failed to start the Minecraft server: ${error.message}`);
      this.setState('offline');
      this.child = null;
    });

    child.on('exit', (code, signal) => {
      this.releaseProcessLock();
      this.child = null;
      this.startedAt = null;
      this.lastExitCode = code;
      if (this.stopping) {
        this.push('system', 'The Minecraft server stopped.');
        this.setState('offline');
      } else if (code !== 0) {
        this.push(
          'system',
          `The Minecraft server exited unexpectedly (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''}).`,
        );
        this.setState('crashed');
      } else {
        this.push('system', 'The Minecraft server stopped.');
        this.setState('offline');
      }
      this.emit('exit', code, signal);
    });
  }

  /**
   * Stops the server gracefully.
   *
   * Sends "stop" on stdin first so the server saves worlds cleanly, then
   * escalates to SIGTERM and SIGKILL if it does not exit in time.
   */
  async stop(options: { force?: boolean } = {}): Promise<void> {
    const child = this.child;
    if (!child) {
      if (this.state !== 'offline') this.setState('offline');
      return;
    }

    this.stopping = true;
    this.setState('stopping');

    if (options.force) {
      child.kill('SIGKILL');
      return;
    }

    this.push('system', 'Stopping the Minecraft server...');
    try {
      child.stdin.write('stop\n');
      child.stdin.end();
    } catch {
      // The pipe may already be closed; the kill path below still applies.
    }

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.push('system', 'Server did not stop in time; sending SIGTERM.');
        child.kill('SIGTERM');
        const hardTimeout = setTimeout(() => {
          this.push('system', 'Server still running; sending SIGKILL.');
          child.kill('SIGKILL');
          resolve();
        }, 10_000);
        child.once('exit', () => {
          clearTimeout(hardTimeout);
          resolve();
        });
      }, SHUTDOWN_GRACE_MS);

      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }

  /** Stops and then starts the server again. */
  async restart(): Promise<void> {
    await this.stop();
    // Give the OS a moment to release the listening socket.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await this.start();
  }

  /**
   * Sends a command to the server console.
   * Throws when the server is not running.
   *
   * A command sent with `internal: true` belongs to the panel's own checks.
   * Its echo and the server's short answer are marked as internal, so the
   * console can keep them out of the operator's view.
   */
  sendCommand(command: string, options: { internal?: boolean } = {}): void {
    if (!this.child) {
      throw new Error('The Minecraft server is not running.');
    }
    const trimmed = command.trim();
    if (!trimmed) return;
    this.child.stdin.write(`${trimmed}\n`);
    if (options.internal) {
      this.internalUntil = Date.now() + 700;
    }
    this.push('system', `> ${trimmed}`, { internal: options.internal === true });
  }

  private resolveJavaBinary(): string {
    const { javaBin } = this.options.config;
    // Allow an absolute path to a JDK that is not on PATH.
    if (javaBin.includes('/') || javaBin.includes('\\')) return javaBin;
    return javaBin;
  }

  private setState(state: ServerState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  /**
   * Splits the stream into lines and pushes them to the console buffer.
   * Minecraft writes partial lines when the console is slow, so the
   * remainder is held until a newline arrives.
   */
  private consume(chunk: string, stream: ConsoleStream): void {
    this.lineRemainder += chunk;
    const parts = this.lineRemainder.split(/\r?\n/);
    this.lineRemainder = parts.pop() ?? '';
    if (this.lineRemainder.length > 32_768) {
      this.push(stream, this.lineRemainder.slice(0, 32_768));
      this.lineRemainder = '';
    }
    for (const part of parts) {
      this.push(stream, part);
    }
  }

  private push(stream: ConsoleStream, text: string, options: { internal?: boolean } = {}): void {
    const line: ConsoleLine = {
      seq: ++this.seq,
      at: Date.now(),
      stream,
      // Paper colour codes are removed here so the console, the log file and
      // the parsers all work with plain text.
      text: stripAnsi(text).slice(0, 32_768),
      // Lines that belong to the panel's own checks are marked, so the
      // console can hide them without losing them.
      internal: options.internal ?? Date.now() < this.internalUntil,
    };

    this.buffer.push(line);
    if (this.buffer.length > this.options.config.consoleBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.options.config.consoleBufferSize);
    }

    if (this.options.logFile) {
      try {
        if (fs.existsSync(this.options.logFile) && fs.statSync(this.options.logFile).size >= 16 * 1024 * 1024) {
          for (let i = 3; i >= 1; i--) {
            const from = i === 1 ? this.options.logFile : `${this.options.logFile}.${i - 1}`;
            if (fs.existsSync(from)) fs.renameSync(from, `${this.options.logFile}.${i}`);
          }
        }
        fs.appendFileSync(
          this.options.logFile,
          `${new Date(line.at).toISOString()} [${stream}]${line.internal ? ' [internal]' : ''} ${line.text}\n`,
          'utf8',
        );
      } catch {
        // Losing a log write must never take the panel down.
      }
    }

    this.detectIssue(line);
    this.emit('line', line);
  }

  /**
   * Flags lines that signal a startup or runtime failure.
   *
   * "Done (...)! For help, type "help"" marks a successful startup, which
   * moves the server into the online state.
   */
  private detectIssue(line: ConsoleLine): void {
    if (/Done \(.*\)! For help, type "help"/.test(line.text)) {
      this.setState('online');
    }

    for (const candidate of STARTUP_ERROR_PATTERNS) {
      if (candidate.pattern.test(line.text)) {
        this.emit('issue', {
          at: line.at,
          severity: candidate.severity,
          message: candidate.message,
        });
        break;
      }
    }
  }

  /** Loads persisted console history so a panel restart keeps the log. */
  loadHistory(maxLines: number): ConsoleLine[] {
    if (!this.options.logFile) return [];
    try {
      if (!fs.existsSync(this.options.logFile)) return [];
      const fd = fs.openSync(this.options.logFile, 'r');
      let raw: string;
      try { const size = fs.fstatSync(fd).size; const buffer = Buffer.alloc(Math.min(size, 1024 * 1024)); fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size-buffer.length)); raw = buffer.toString('utf8'); } finally { fs.closeSync(fd); }
      const lines = raw.split(/\r?\n/).filter(Boolean).slice(-maxLines);
      const restored: ConsoleLine[] = [];
      for (const raw2 of lines) {
        const match = /^(\S+)\s+\[(stdout|stderr|system)\](\s+\[internal\])?\s?(.*)$/.exec(raw2);
        if (!match) continue;
        restored.push({
          seq: ++this.seq,
          at: Date.parse(match[1]!) || Date.now(),
          stream: match[2] as ConsoleStream,
          text: match[4] ?? '',
          internal:
            match[3] !== undefined ||
            LEGACY_INTERNAL_PATTERNS.some((pattern) => pattern.test(match[4] ?? '')),
        });
      }
      this.buffer.push(...restored);
      return restored;
    } catch {
      return [];
    }
  }
}
