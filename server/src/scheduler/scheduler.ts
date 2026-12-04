import type { Db } from '../db.js';
import type { ScheduledTask, TaskRun, TaskType } from '../contract.js';

/**
 * Cron expression handling.
 *
 * Implements the standard five-field format:
 * minute hour day-of-month month day-of-week
 *
 * Each field supports a wildcard, a step such as "every 5", a range such
 * as "a-b", a comma separated list, and a stepped range.
 * Day-of-week accepts 0-7 where both 0 and 7 mean Sunday.
 */
export interface CronFields {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
}

export function parseCron(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new Error(
      `A cron expression must have five fields (minute hour day month weekday), received "${expression}".`,
    );
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];

  return {
    minutes: parseField(minute, 0, 59),
    hours: parseField(hour, 0, 23),
    daysOfMonth: parseField(dayOfMonth, 1, 31),
    months: parseField(month, 1, 12),
    daysOfWeek: normaliseWeekdays(parseField(dayOfWeek, 0, 7)),
  };
}

function parseField(field: string, min: number, max: number): Set<number> {
  const values = new Set<number>();

  for (const segment of field.split(',')) {
    const [rangePart, stepPart] = segment.split('/');
    const step = stepPart ? Number.parseInt(stepPart, 10) : 1;

    if (!Number.isFinite(step) || step <= 0) {
      throw new Error(`"${segment}" is not a valid cron step.`);
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = max;
    } else if (rangePart!.includes('-')) {
      const [from, to] = rangePart!.split('-');
      start = Number.parseInt(from!, 10);
      end = Number.parseInt(to!, 10);
    } else {
      start = Number.parseInt(rangePart!, 10);
      end = stepPart ? max : start;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      throw new Error(`"${segment}" is not a valid cron range.`);
    }
    if (start < min || end > max || start > end) {
      throw new Error(
        `"${segment}" is outside the allowed range ${min}-${max} for this cron field.`,
      );
    }

    for (let value = start; value <= end; value += step) {
      values.add(value);
    }
  }

  if (values.size === 0) {
    throw new Error(`"${field}" does not match any value.`);
  }
  return values;
}

/** Converts weekday 7 to 0 so Sunday matches in both forms. */
function normaliseWeekdays(days: Set<number>): Set<number> {
  const result = new Set<number>();
  for (const day of days) {
    result.add(day === 7 ? 0 : day);
  }
  return result;
}

/** Checks whether a date matches the cron expression. */
export function cronMatches(expression: string, date: Date): boolean {
  const fields = parseCron(expression);

  const minute = date.getMinutes();
  const hour = date.getHours();
  const dayOfMonth = date.getDate();
  const month = date.getMonth() + 1;
  const dayOfWeek = date.getDay();

  if (!fields.minutes.has(minute)) return false;
  if (!fields.hours.has(hour)) return false;
  if (!fields.months.has(month)) return false;

  // When both day-of-month and day-of-week are restricted, the schedule
  // fires when either matches. This matches standard cron behaviour.
  const dayOfMonthRestricted = fields.daysOfMonth.size !== 31;
  const dayOfWeekRestricted = fields.daysOfWeek.size !== 7;

  if (dayOfMonthRestricted && dayOfWeekRestricted) {
    return fields.daysOfMonth.has(dayOfMonth) || fields.daysOfWeek.has(dayOfWeek);
  }
  if (dayOfMonthRestricted) return fields.daysOfMonth.has(dayOfMonth);
  if (dayOfWeekRestricted) return fields.daysOfWeek.has(dayOfWeek);
  return true;
}

/**
 * The next time a cron expression fires, in the given timezone.
 *
 * Returns null when the expression can never fire, such as a day of month
 * that does not exist in any upcoming month.
 */
export function nextRun(expression: string, from: Date, timezone: string): Date | null {
  const fields = parseCron(expression);

  // Work in the target timezone, then convert back.
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  for (let offsetMinutes = 1; offsetMinutes <= 366 * 24 * 60; offsetMinutes += 1) {
    const candidate = new Date(from.getTime() + offsetMinutes * 60_000);
    const parts = formatter.formatToParts(candidate);
    const get = (type: string): number =>
      Number.parseInt(parts.find((part) => part.type === type)?.value ?? '0', 10);

    const minute = get('minute');
    const hour = get('hour') % 24;
    const day = get('day');
    const month = get('month');
    const weekday = new Date(
      Date.UTC(get('year'), month - 1, day),
    ).getUTCDay();

    if (
      fields.minutes.has(minute) &&
      fields.hours.has(hour) &&
      fields.months.has(month) &&
      matchesDay(fields, day, weekday)
    ) {
      // Convert the local wall-clock time back to a real instant.
      const utcGuess = Date.UTC(get('year'), month - 1, day, hour, minute);
      const offset = guessTimezoneOffsetMs(utcGuess, timezone);
      return new Date(utcGuess - offset);
    }
  }

  return null;
}

function matchesDay(fields: CronFields, dayOfMonth: number, dayOfWeek: number): boolean {
  const dayOfMonthRestricted = fields.daysOfMonth.size !== 31;
  const dayOfWeekRestricted = fields.daysOfWeek.size !== 7;

  if (dayOfMonthRestricted && dayOfWeekRestricted) {
    return fields.daysOfMonth.has(dayOfMonth) || fields.daysOfWeek.has(dayOfWeek);
  }
  if (dayOfMonthRestricted) return fields.daysOfMonth.has(dayOfMonth);
  if (dayOfWeekRestricted) return fields.daysOfWeek.has(dayOfWeek);
  return true;
}

/**
 * Works out the offset between UTC and a timezone for a given instant.
 * Uses the difference between two formatted readings to avoid relying on
 * the deprecated Date.toLocaleString offset behaviour.
 */
function guessTimezoneOffsetMs(utcMs: number, timezone: string): number {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date(utcMs));
  const get = (type: string): number =>
    Number.parseInt(parts.find((part) => part.type === type)?.value ?? '0', 10);

  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );

  return asUtc - utcMs;
}

/**
 * Runs scheduled tasks.
 *
 * The scheduler evaluates every task once a minute and fires the ones
 * whose cron expression matches the current minute.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private lastTick = 0;
  private readonly warnedFor = new Map<number, Set<number>>();

  constructor(
    private readonly db: Db,
    private readonly handlers: {
      onBackup: (task: ScheduledTask) => Promise<string>;
      onCommand: (task: ScheduledTask) => Promise<string>;
      onRestart: (task: ScheduledTask) => Promise<string>;
      onAnnouncement: (task: ScheduledTask) => Promise<string>;
    },
  ) {}

  start(): void {
    if (this.timer) return;
    // Evaluate every 20 seconds so a minute boundary is not missed.
    this.timer = setInterval(() => {
      this.tick().catch(() => undefined);
    }, 20_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Lists the configured tasks. */
  list(): ScheduledTask[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, type, schedule, timezone, enabled, command, warning_minutes,
                last_run_at, last_status, last_message, created_at
           FROM scheduled_tasks ORDER BY id ASC`,
      )
      .all() as unknown as {
      id: number;
      name: string;
      type: string;
      schedule: string;
      timezone: string;
      enabled: number;
      command: string | null;
      warning_minutes: string;
      last_run_at: string | null;
      last_status: string | null;
      last_message: string | null;
      created_at: string;
    }[];

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type as TaskType,
      schedule: row.schedule,
      timezone: row.timezone,
      enabled: row.enabled === 1,
      command: row.command,
      warningMinutes: safeParseArray(row.warning_minutes),
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status as ScheduledTask['lastStatus'],
      lastMessage: row.last_message,
      nextRunAt: this.nextRunFor(row),
      createdAt: row.created_at,
    }));
  }

  private nextRunFor(row: {
    id: number;
    schedule: string;
    timezone: string;
    enabled: number;
  }): string | null {
    if (row.enabled !== 1) return null;
    try {
      const next = nextRun(row.schedule, new Date(), row.timezone);
      return next ? next.toISOString() : null;
    } catch {
      return null;
    }
  }

  create(input: {
    name: string;
    type: TaskType;
    schedule: string;
    timezone: string;
    command?: string | null;
    warningMinutes?: number[];
  }): ScheduledTask {
    // Validate the expression before storing it.
    parseCron(input.schedule);

    const result = this.db
      .prepare(
        `INSERT INTO scheduled_tasks (name, type, schedule, timezone, enabled, command, warning_minutes, created_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        input.name,
        input.type,
        input.schedule,
        input.timezone,
        input.command ?? null,
        JSON.stringify(input.warningMinutes ?? []),
        new Date().toISOString(),
      );

    const id = Number(result.lastInsertRowid);
    return this.list().find((task) => task.id === id)!;
  }

  update(id: number, changes: Partial<{
    name: string;
    type: TaskType;
    schedule: string;
    timezone: string;
    enabled: boolean;
    command: string | null;
    warningMinutes: number[];
  }>): ScheduledTask | null {
    const existing = this.list().find((task) => task.id === id);
    if (!existing) return null;

    if (changes.schedule) parseCron(changes.schedule);

    this.db
      .prepare(
        `UPDATE scheduled_tasks
            SET name = ?, type = ?, schedule = ?, timezone = ?, enabled = ?, command = ?, warning_minutes = ?
          WHERE id = ?`,
      )
      .run(
        changes.name ?? existing.name,
        changes.type ?? existing.type,
        changes.schedule ?? existing.schedule,
        changes.timezone ?? existing.timezone,
        (changes.enabled ?? existing.enabled) ? 1 : 0,
        changes.command === undefined ? existing.command : changes.command,
        JSON.stringify(changes.warningMinutes ?? existing.warningMinutes),
        id,
      );

    return this.list().find((task) => task.id === id) ?? null;
  }

  remove(id: number): boolean {
    const result = this.db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id);
    return result.changes > 0;
  }

  /** Recent task runs, newest first. */
  runs(limit = 100): TaskRun[] {
    const rows = this.db
      .prepare(
        `SELECT id, task_id, task_name, started_at, finished_at, status, output
           FROM task_runs ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as unknown as {
      id: number;
      task_id: number;
      task_name: string;
      started_at: string;
      finished_at: string | null;
      status: string;
      output: string | null;
    }[];

    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      taskName: row.task_name,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      status: row.status as TaskRun['status'],
      output: row.output,
    }));
  }

  /**
   * Evaluates the schedule and runs anything that is due.
   *
   * Also sends the pre-execution warnings a task asked for, such as the
   * 15, 5 and 1 minute notices before a daily restart.
   */
  private async tick(): Promise<void> {
    const now = new Date();
    // Only evaluate once per minute.
    const minuteKey = Math.floor(now.getTime() / 60_000);
    if (minuteKey === this.lastTick) return;
    this.lastTick = minuteKey;

    for (const task of this.list()) {
      if (!task.enabled) continue;

      try {
        await this.checkWarnings(task, now);

        if (!cronMatches(task.schedule, now)) continue;
        await this.runTask(task);
      } catch (error) {
        this.recordRun(task, 'failed', error instanceof Error ? error.message : String(error));
      }
    }
  }

  /**
   * Sends a warning when the task is about to run.
   *
   * The warning is sent when the current time is exactly the requested
   * number of minutes before the next scheduled run.
   */
  private async checkWarnings(task: ScheduledTask, now: Date): Promise<void> {
    if (task.warningMinutes.length === 0) return;
    if (task.type !== 'restart' && task.type !== 'command') return;

    const upcoming = nextRun(task.schedule, now, task.timezone);
    if (!upcoming) return;

    const minutesUntil = Math.round((upcoming.getTime() - now.getTime()) / 60_000);
    if (!task.warningMinutes.includes(minutesUntil)) return;

    // Avoid sending the same warning twice.
    const sent = this.warnedFor.get(task.id) ?? new Set<number>();
    if (sent.has(minutesUntil)) return;
    sent.add(minutesUntil);
    this.warnedFor.set(task.id, sent);

    await this.handlers.onAnnouncement({
      ...task,
      command: `Server restart in ${minutesUntil} minute${minutesUntil === 1 ? '' : 's'}.`,
    });
  }

  /** Executes a task and records the outcome. */
  async runTask(task: ScheduledTask): Promise<void> {
    let output: string;
    try {
      switch (task.type) {
        case 'backup':
          output = await this.handlers.onBackup(task);
          break;
        case 'command':
          output = await this.handlers.onCommand(task);
          break;
        case 'restart':
          output = await this.handlers.onRestart(task);
          break;
        case 'announcement':
          output = await this.handlers.onAnnouncement(task);
          break;
        default:
          throw new Error(`Unsupported task type: ${task.type}`);
      }
      this.recordRun(task, 'success', output);
    } catch (error) {
      this.recordRun(task, 'failed', error instanceof Error ? error.message : String(error));
      throw error;
    }
  }

  private recordRun(task: ScheduledTask, status: 'success' | 'failed', output: string): void {
    const now = new Date().toISOString();

    const runResult = this.db
      .prepare(
        `INSERT INTO task_runs (task_id, task_name, started_at, finished_at, status, output)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(task.id, task.name, now, now, status, output.slice(0, 2000));

    this.db
      .prepare(
        `UPDATE scheduled_tasks SET last_run_at = ?, last_status = ?, last_message = ? WHERE id = ?`,
      )
      .run(now, status, output.slice(0, 500), task.id);

    void runResult;
  }
}

function safeParseArray(value: string): number[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'number') : [];
  } catch {
    return [];
  }
}
