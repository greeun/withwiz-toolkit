/** Minimal logger the jobs module writes to. The toolkit `logger` and `console` both satisfy it. */
export interface JobLogger {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/** Releases a lock taken by {@link JobLock}. */
export type JobLockRelease = () => Promise<void> | void;

/**
 * Cross-process lock, supplied by the app. Resolve to a release function when the lock was taken
 * and to `null` when another process holds it. The module ships no lock of its own: the right one
 * depends on the database driver and on whether a transaction pooler sits in front of it.
 *
 * The signal aborts when the timeout passes or shutdown starts while the lock is still being
 * taken. The run then ends without waiting; a lock that arrives later is released at once.
 */
export type JobLock = (signal: AbortSignal) => Promise<JobLockRelease | null> | JobLockRelease | null;

/**
 * Work of a job. The signal aborts when the timeout passes or the process starts shutting down
 * (`signal.reason` is `JobTimeoutError` or `JobShutdownError`). Abort does not stop the function:
 * check the signal between units of work and return.
 */
export type JobFn = (signal: AbortSignal) => unknown;

/**
 * - `ok`: the function returned.
 * - `failed`: the function threw, or taking the lock threw.
 * - `timeout`: the timeout passed before the function settled.
 * - `skipped`: the previous run of the same name is still in flight, or the process is shutting down.
 *   A skip is counted in `skips` and `lastSkippedAt`; it does not replace `lastStatus`.
 * - `locked`: another process holds the lock.
 */
export type JobRunStatus = 'ok' | 'failed' | 'timeout' | 'skipped' | 'locked';

export interface JobRunResult {
  status: JobRunStatus;
  durationMs: number;
  error?: unknown;
}

export interface RunExclusiveOptions {
  /**
   * Aborts the signal after this long, counted from the start of the run (taking the lock
   * included). The run still counts as in flight until the function settles.
   */
  timeoutMs?: number;
  /** Called when the timeout passes, while the function may still be running. An error it throws is logged. */
  onTimeout?: () => void;
  lock?: JobLock;
  /** Default: `console`. */
  logger?: JobLogger;
}

/** Two copies of the package have two copies of this class: test `error.name`, not `instanceof`. */
export class JobTimeoutError extends Error {
  constructor(name: string, timeoutMs: number) {
    super(`Job "${name}" timed out after ${timeoutMs}ms`);
    this.name = 'JobTimeoutError';
  }
}

export class JobShutdownError extends Error {
  constructor() {
    super('The process is shutting down');
    this.name = 'JobShutdownError';
  }
}

export interface JobStatus {
  name: string;
  running: boolean;
  scheduled: boolean;
  runs: number;
  skips: number;
  failures: number;
  consecutiveFailures: number;
  lastStatus?: JobRunStatus;
  lastStartedAt?: string;
  lastFinishedAt?: string;
  lastDurationMs?: number;
  lastError?: string;
  lastSkippedAt?: string;
  nextRunAt?: string;
}

export interface JobsStatus {
  shuttingDown: boolean;
  jobs: JobStatus[];
}
