import { consoleLogger, describeError, getJobState, getRegistry } from './registry';
import {
  JobShutdownError,
  JobTimeoutError,
  type JobFn,
  type JobLockRelease,
  type JobRunResult,
  type RunExclusiveOptions,
} from './types';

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
    state.lastStatus = 'skipped';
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
        logger.error(`[jobs] ${name} ${result.status}`, { durationMs, error: state.lastError });
      }
    }
    return { ...result, durationMs };
  };

  let release: JobLockRelease | null = null;
  if (options.lock) {
    try {
      release = await options.lock();
    } catch (error) {
      return finish({ status: 'failed', error });
    }
    if (!release) return finish({ status: 'locked' });
  }

  const controller = new AbortController();
  const onShutdown = () => controller.abort(new JobShutdownError());
  if (registry.shutdown.signal.aborted) onShutdown();
  else registry.shutdown.signal.addEventListener('abort', onShutdown, { once: true });

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      const error = new JobTimeoutError(name, timeoutMs);
      // Recorded now, not when the function settles: a function that never settles would hide it.
      state.lastStatus = 'timeout';
      state.lastError = error.message;
      logger.error(`[jobs] ${name} timed out and is still running`, { timeoutMs });
      controller.abort(error);
      options.onTimeout?.();
    }, timeoutMs);
    timer.unref?.();
  }

  try {
    await fn(controller.signal);
    return finish(timedOut ? { status: 'timeout', error: controller.signal.reason } : { status: 'ok' });
  } catch (error) {
    return finish(timedOut ? { status: 'timeout', error: controller.signal.reason } : { status: 'failed', error });
  } finally {
    if (timer) clearTimeout(timer);
    registry.shutdown.signal.removeEventListener('abort', onShutdown);
    if (release) {
      try {
        await release();
      } catch (error) {
        logger.warn(`[jobs] ${name} lock release failed`, { error: describeError(error) });
      }
    }
  }
}
