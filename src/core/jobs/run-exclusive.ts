import { MAX_TIMER_MS, consoleLogger, describeError, errorMeta, getJobState, getRegistry } from './registry';
import {
  JobShutdownError,
  JobTimeoutError,
  type JobFn,
  type JobLockRelease,
  type JobLogger,
  type JobRunResult,
  type RunExclusiveOptions,
} from './types';

/** Longest wait for a lock release before the run is reported as finished anyway. */
const RELEASE_TIMEOUT_MS = 5000;

const ABORTED = Symbol('aborted');

/**
 * Runs `fn` unless a run of the same `name` is still in flight in this process.
 *
 * It never throws: the outcome is in the result and in `getJobsStatus()`. Use it for any trigger
 * (a timer, a cron library, a cron route, `after()`), so they all share one overlap guard.
 *
 * The overlap guard is per process. With more than one replica, pass `lock`.
 */
export async function runExclusive(name: string, fn: JobFn, options: RunExclusiveOptions = {}): Promise<JobRunResult> {
  const registry = getRegistry();
  const state = getJobState(name);
  const logger = options.logger ?? consoleLogger;

  if (state.running || registry.shuttingDown) {
    state.skips++;
    state.lastSkippedAt = Date.now();
    if (state.running) logger.warn(`[jobs] ${name} skipped: previous run still in flight`);
    return { status: 'skipped', durationMs: 0 };
  }

  state.running = true;
  const run = execute(name, fn, options).finally(() => {
    state.running = false;
    registry.inflight.delete(run);
  });
  registry.inflight.add(run);
  return run;
}

async function execute(name: string, fn: JobFn, options: RunExclusiveOptions): Promise<JobRunResult> {
  const registry = getRegistry();
  const state = getJobState(name);
  const logger = options.logger ?? consoleLogger;
  const startedAt = Date.now();
  state.lastStartedAt = startedAt;

  const finish = (result: Omit<JobRunResult, 'durationMs'>): JobRunResult => {
    const durationMs = Date.now() - startedAt;
    if (result.status === 'skipped') {
      state.skips++;
      state.lastSkippedAt = startedAt + durationMs;
      return { ...result, durationMs };
    }
    state.lastStatus = result.status;
    state.lastFinishedAt = startedAt + durationMs;
    state.lastDurationMs = durationMs;
    if (result.status === 'locked') {
      state.skips++;
    } else {
      state.runs++;
      if (result.status === 'ok') {
        state.consecutiveFailures = 0;
        state.lastError = undefined;
      } else {
        state.failures++;
        state.consecutiveFailures++;
        state.lastError = describeError(result.error);
        logger.error(`[jobs] ${name} ${result.status}`, { durationMs, ...errorMeta(result.error) });
      }
    }
    return { ...result, durationMs };
  };

  const controller = new AbortController();
  const onShutdown = () => controller.abort(new JobShutdownError());
  if (registry.shutdown.signal.aborted) onShutdown();
  else registry.shutdown.signal.addEventListener('abort', onShutdown, { once: true });

  // The timer starts before the lock is taken, so a lock that never answers is reported as well.
  let timeoutError: JobTimeoutError | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && timeoutMs > 0) {
    timer = setTimeout(
      () => {
        timeoutError = new JobTimeoutError(name, timeoutMs);
        // Recorded now, not when the function settles: a function that never settles would hide it.
        state.lastStatus = 'timeout';
        state.lastError = timeoutError.message;
        logger.error(`[jobs] ${name} timed out and is still running`, { timeoutMs });
        controller.abort(timeoutError);
        try {
          options.onTimeout?.();
        } catch (error) {
          logger.error(`[jobs] ${name} onTimeout failed`, errorMeta(error));
        }
      },
      Math.min(timeoutMs, MAX_TIMER_MS),
    );
    timer.unref?.();
  }

  let release: JobLockRelease | null = null;
  try {
    if (options.lock) {
      const lock = options.lock;
      const pending = Promise.resolve().then(() => lock(controller.signal));
      let acquired: JobLockRelease | null | typeof ABORTED;
      try {
        acquired = await Promise.race([pending, whenAborted(controller.signal)]);
      } catch (error) {
        return finish({ status: 'failed', error });
      }
      if (acquired === ABORTED) {
        // Nobody waits for this lock any more: give it back if it arrives.
        void pending.then((late) => late?.()).catch(() => undefined);
        return finish(timeoutError ? { status: 'timeout', error: timeoutError } : { status: 'skipped' });
      }
      if (!acquired) return finish({ status: 'locked' });
      release = acquired;
    }

    try {
      await fn(controller.signal);
      return finish(timeoutError ? { status: 'timeout', error: timeoutError } : { status: 'ok' });
    } catch (error) {
      return finish(timeoutError ? { status: 'timeout', error: timeoutError } : { status: 'failed', error });
    }
  } finally {
    if (timer) clearTimeout(timer);
    registry.shutdown.signal.removeEventListener('abort', onShutdown);
    if (release) await releaseLock(name, release, logger);
  }
}

function whenAborted(signal: AbortSignal): Promise<typeof ABORTED> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(ABORTED);
    else signal.addEventListener('abort', () => resolve(ABORTED), { once: true });
  });
}

/** Waits for the release, but not for ever: a release that hangs must not keep the name busy. */
async function releaseLock(name: string, release: JobLockRelease, logger: JobLogger): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const released = Promise.resolve()
    .then(release)
    .catch((error: unknown) => logger.warn(`[jobs] ${name} lock release failed`, errorMeta(error)));
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn(`[jobs] ${name} lock release still pending`, { waitedMs: RELEASE_TIMEOUT_MS });
      resolve();
    }, RELEASE_TIMEOUT_MS);
    timer.unref?.();
  });
  await Promise.race([released, limit]);
  if (timer) clearTimeout(timer);
}
