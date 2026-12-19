import { MAX_TIMER_MS, consoleLogger, errorMeta, getJobState, getRegistry } from './registry';
import { runExclusive } from './run-exclusive';
import type { JobFn, JobRunResult, RunExclusiveOptions } from './types';

export interface StartJobOptions extends RunExclusiveOptions {
  /** Unique per process. Starting a second job with the same name replaces the first. */
  name: string;
  run: JobFn;
  /**
   * Time from the start of one run to the start of the next. A run that takes longer is followed at
   * once. Any length works: a delay longer than a timer can hold (about 24.8 days) is slept in parts.
   */
  everyMs: number;
  /** Delay before the first run. Default: `everyMs`. */
  firstDelayMs?: number;
  /** `false` starts nothing. Pass an env check here, e.g. `process.env.SCHEDULER_ENABLED === 'true'`. */
  enabled?: boolean;
  /** Adds a random 0..jitterMs to every delay, so replicas do not all tick at the same instant. */
  jitterMs?: number;
  /**
   * After a failed or timed-out run, the delay becomes `everyMs * factor^consecutiveFailures`,
   * capped at `maxMs`. It returns to `everyMs` after the next successful run.
   */
  backoff?: { factor?: number; maxMs: number };
  /**
   * Replaces `everyMs` (and `backoff`) for the delay after each run, e.g. the time until the next
   * match of a cron expression. `firstDelayMs` still applies to the first run when it is set.
   * `last` is `undefined` before the first run and after a timeout whose run has not returned yet.
   * When it throws or returns something that is not a finite number, the error is logged and the
   * job waits `everyMs` (one minute when `everyMs` is not set) instead.
   */
  nextDelayMs?: (last: JobRunResult | undefined) => number;
  /** Source of jitter, 0..1. Default: `Math.random`. */
  random?: () => number;
}

export interface JobHandle {
  /** Stops scheduling. A run in flight continues to its end. */
  stop(): void;
}

const NOOP_HANDLE: JobHandle = { stop() {} };

/** Used when `nextDelayMs` fails and `everyMs` is not set. */
const FALLBACK_DELAY_MS = 60_000;

/**
 * Runs `run` on a timer through {@link runExclusive}. Call it from the app's `instrumentation.ts`
 * (Node.js runtime only); importing this module starts nothing.
 *
 * The timer does not keep the process alive, and it stops when shutdown starts.
 *
 * Set `timeoutMs`. The next run is scheduled when a run settles, so without a timeout a run that
 * never settles (a hung connection) ends the schedule silently. With it, the timeout is logged and
 * later ticks are logged as skipped until the stuck run returns.
 */
export function startJob(options: StartJobOptions): JobHandle {
  const { name, run, everyMs } = options;
  const logger = options.logger ?? consoleLogger;
  const everyMsValid = Number.isFinite(everyMs) && everyMs > 0;
  if (!everyMsValid && !options.nextDelayMs) {
    throw new Error(`startJob("${name}"): everyMs must be a finite number greater than 0`);
  }

  const registry = getRegistry();
  registry.jobs.get(name)?.stop?.(); // a dev-server reload or a second register() call: the newest definition wins
  if (options.enabled === false) {
    logger.info(`[jobs] ${name} disabled`);
    return NOOP_HANDLE;
  }
  if (registry.shuttingDown) {
    logger.warn(`[jobs] ${name} not started: the process is shutting down`);
    return NOOP_HANDLE;
  }
  const state = getJobState(name);
  const fallbackDelayMs = everyMsValid ? everyMs : FALLBACK_DELAY_MS;

  const random = options.random ?? Math.random;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    registry.shutdown.signal.removeEventListener('abort', stop);
    if (state.stop === stop) {
      state.stop = undefined;
      state.scheduled = false;
      state.nextRunAt = undefined;
    }
  };

  const arm = (runAt: number) => {
    if (stopped) return;
    const remaining = Math.max(0, runAt - Date.now());
    if (timer) clearTimeout(timer); // one timer at a time, whoever asks
    // A delay above MAX_TIMER_MS would fire after 1 ms: sleep in parts instead.
    timer = remaining > MAX_TIMER_MS ? setTimeout(() => arm(runAt), MAX_TIMER_MS) : setTimeout(tick, remaining);
    timer.unref?.();
  };

  const schedule = (delayMs: number) => {
    if (stopped) return;
    let delay = delayMs;
    if (!Number.isFinite(delay)) {
      logger.error(`[jobs] ${name} got a delay that is not a finite number`, { delayMs: String(delayMs), fallbackDelayMs });
      delay = fallbackDelayMs;
    }
    const jitter = options.jitterMs && options.jitterMs > 0 ? random() * options.jitterMs : 0;
    const runAt = Date.now() + Math.max(0, delay) + (Number.isFinite(jitter) ? jitter : 0);
    state.nextRunAt = runAt;
    arm(runAt);
  };

  /** `nextDelayMs` is the app's code: an error there must not end the schedule. */
  const customDelay = (last: JobRunResult | undefined): number => {
    try {
      return options.nextDelayMs!(last);
    } catch (error) {
      logger.error(`[jobs] ${name} nextDelayMs failed`, { ...errorMeta(error), fallbackDelayMs });
      return fallbackDelayMs;
    }
  };

  const delayAfter = (result: JobRunResult): number => {
    if (options.nextDelayMs) return customDelay(result);
    let base = everyMs;
    const failed = result.status === 'failed' || result.status === 'timeout';
    if (options.backoff && failed) {
      const factor = options.backoff.factor ?? 2;
      base = Math.min(everyMs * factor ** state.consecutiveFailures, options.backoff.maxMs);
    }
    return base - result.durationMs;
  };

  const tick = () => {
    void runExclusive(name, run, {
      ...options,
      // A run that never settles would end the schedule without a trace. Keep ticking instead: each
      // tick is skipped and logged until the stuck run returns.
      onTimeout: () => {
        try {
          options.onTimeout?.();
        } catch (error) {
          logger.error(`[jobs] ${name} onTimeout failed`, errorMeta(error));
        }
        schedule(options.nextDelayMs ? customDelay(undefined) : everyMs);
      },
    }).then((result) => schedule(delayAfter(result)));
  };

  state.stop = stop;
  state.scheduled = true;
  registry.shutdown.signal.addEventListener('abort', stop, { once: true });
  schedule(options.firstDelayMs ?? (options.nextDelayMs ? customDelay(undefined) : everyMs));
  logger.info(`[jobs] ${name} started`, { everyMs, firstDelayMs: options.firstDelayMs });
  return { stop };
}
