import { consoleLogger, getJobState, getRegistry } from './registry';
import { runExclusive } from './run-exclusive';
import type { JobFn, JobRunResult, RunExclusiveOptions } from './types';

export interface StartJobOptions extends RunExclusiveOptions {
  /** Unique per process. Starting a second job with the same name replaces the first. */
  name: string;
  run: JobFn;
  /** Time from the start of one run to the start of the next. A run that takes longer is followed at once. */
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
  if (options.enabled === false) {
    logger.info(`[jobs] ${name} disabled`);
    return NOOP_HANDLE;
  }
  if (!(everyMs > 0) && !options.nextDelayMs) throw new Error(`startJob("${name}"): everyMs must be greater than 0`);

  const registry = getRegistry();
  const state = getJobState(name);
  state.stop?.(); // a dev-server reload or a second register() call: the newest definition wins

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

  const schedule = (delayMs: number) => {
    if (stopped) return;
    const delay = Math.max(0, delayMs) + (options.jitterMs ? random() * options.jitterMs : 0);
    state.nextRunAt = Date.now() + delay;
    if (timer) clearTimeout(timer); // one timer at a time, whoever asks
    timer = setTimeout(tick, delay);
    timer.unref?.();
  };

  const delayAfter = (result: JobRunResult): number => {
    if (options.nextDelayMs) return options.nextDelayMs(result);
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
        options.onTimeout?.();
        schedule(everyMs > 0 ? everyMs : (options.nextDelayMs?.(undefined) ?? 0));
      },
    }).then((result) => schedule(delayAfter(result)));
  };

  state.stop = stop;
  state.scheduled = true;
  registry.shutdown.signal.addEventListener('abort', stop, { once: true });
  schedule(options.firstDelayMs ?? (options.nextDelayMs ? options.nextDelayMs(undefined) : everyMs));
  logger.info(`[jobs] ${name} started`, { everyMs, firstDelayMs: options.firstDelayMs });
  return { stop };
}
