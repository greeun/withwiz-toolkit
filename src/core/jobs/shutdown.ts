import { consoleLogger, describeError, getRegistry } from './registry';
import type { JobLogger } from './types';

type ShutdownSignal = 'SIGTERM' | 'SIGINT';

/** The part of `process` the shutdown handler uses. Tests pass a fake. */
export interface ShutdownProcess {
  exit(code?: number): never;
  prependListener(event: ShutdownSignal, listener: () => void): unknown;
  removeListener(event: ShutdownSignal, listener: () => void): unknown;
}

export interface InstallShutdownOptions {
  /**
   * Longest wait after the signal before the process exits anyway. Keep it below the time the
   * platform waits before it kills the process (Docker: 10s by default; Railway: 0s unless
   * `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` is set). Default: 8000.
   */
  deadlineMs?: number;
  /** Default: `['SIGTERM', 'SIGINT']`. */
  signals?: ShutdownSignal[];
  /**
   * Exit as soon as the drain ends, without waiting for somebody else to call `process.exit`.
   * Leave it `false` under a Next.js server, which calls `process.exit` itself once requests in
   * flight are finished. Set it to `true` in a plain Node.js process (a worker script), or when
   * `NEXT_MANUAL_SIG_HANDLE` is set. Default: `false`.
   */
  exitWhenDrained?: boolean;
  /** Default: `console`. */
  logger?: JobLogger;
  /** Default: the global `process`. */
  process?: ShutdownProcess;
}

const SIGNAL_EXIT_CODE: Record<ShutdownSignal, number> = { SIGINT: 130, SIGTERM: 143 };

/**
 * Registers work to finish before the process exits (flush a buffer, close a client).
 * Hooks run in parallel with the wait for running jobs. Returns a function that removes the hook.
 * It takes effect only after {@link installShutdown} was called.
 */
export function onShutdown(name: string, run: () => unknown): () => void {
  const { hooks } = getRegistry();
  const hook = { name, run };
  hooks.add(hook);
  return () => {
    hooks.delete(hook);
  };
}

/**
 * Makes the process wait for running jobs and shutdown hooks when it receives SIGTERM or SIGINT.
 * Call it once from the app's `instrumentation.ts` (Node.js runtime only). A second call is ignored.
 *
 * On the signal it stops the job timers, aborts the signal of running jobs, and holds back
 * `process.exit` until both of these are true, or the deadline passes:
 *   1. running jobs and shutdown hooks have settled;
 *   2. something called `process.exit` (a Next.js server does, after it closed the HTTP server and
 *      finished the requests in flight), or `exitWhenDrained` is set.
 *
 * Requirements and limits:
 *   - Nothing else in the app may call `process.exit` from its own signal listener. Such a call
 *     counts as (2), so requests in flight are cut off. Move that work into `onShutdown`.
 *   - Code that follows a held-back `process.exit(...)` call keeps running.
 *   - It is a best effort. A killed process (SIGKILL, out of memory, a crash) runs none of it, so
 *     keep the state a job needs to resume in the database.
 *   - `next dev` kills the server process without waiting. This has no effect there.
 */
export function installShutdown(options: InstallShutdownOptions = {}): void {
  const registry = getRegistry();
  if (registry.shutdownInstalled) return;
  registry.shutdownInstalled = true;

  const proc = options.process ?? (process as unknown as ShutdownProcess);
  const logger = options.logger ?? consoleLogger;
  const deadlineMs = options.deadlineMs ?? 8000;
  const signals = options.signals ?? ['SIGTERM', 'SIGINT'];
  const listeners = new Map<ShutdownSignal, () => void>();

  const begin = (signal: ShutdownSignal) => {
    if (registry.shuttingDown) return; // a repeated signal
    registry.shuttingDown = true;

    const realExit = proc.exit.bind(proc);
    const startedAt = Date.now();
    let drained = false;
    let exitRequested = options.exitWhenDrained === true;
    let exitCode: number | undefined;
    let exited = false;

    const exit = (code: number) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      realExit(code);
    };
    const exitIfReady = () => {
      if (drained && exitRequested) exit(exitCode ?? SIGNAL_EXIT_CODE[signal]);
    };

    const deadline = setTimeout(() => {
      if (drained) {
        // Jobs are done; only the exit call is missing (e.g. a client holds a connection open).
        exit(exitCode ?? SIGNAL_EXIT_CODE[signal]);
      } else {
        logger.error('[jobs] shutdown deadline passed with work still running', { deadlineMs });
        exit(1);
      }
    }, deadlineMs);

    proc.exit = ((code?: number) => {
      if (exitCode === undefined && code !== undefined) exitCode = code;
      exitRequested = true;
      exitIfReady();
      return undefined as never;
    }) as ShutdownProcess['exit'];

    const hooks = [...registry.hooks];
    registry.shutdown.abort(); // stops timers and aborts the signal of running jobs
    const jobs = [...registry.inflight];
    logger.info(`[jobs] ${signal} received, draining`, { jobs: jobs.length, hooks: hooks.length, deadlineMs });

    const hookRuns = hooks.map(async (hook) => {
      try {
        await hook.run();
      } catch (error) {
        logger.error(`[jobs] shutdown hook "${hook.name}" failed`, { error: describeError(error) });
      }
    });

    void Promise.allSettled([...jobs, ...hookRuns]).then(() => {
      drained = true;
      logger.info('[jobs] drained', { durationMs: Date.now() - startedAt });
      exitIfReady();
    });
  };

  for (const signal of signals) {
    const listener = () => begin(signal);
    listeners.set(signal, listener);
    // First in line, so the exit gate is in place before any other listener can call process.exit.
    proc.prependListener(signal, listener);
  }

  registry.uninstallShutdown = () => {
    for (const [signal, listener] of listeners) proc.removeListener(signal, listener);
    registry.shutdownInstalled = false;
    registry.uninstallShutdown = undefined;
  };
}
