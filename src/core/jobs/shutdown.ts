import { consoleLogger, errorMeta, getRegistry } from './registry';
import type { JobLogger } from './types';

type ShutdownSignal = 'SIGTERM' | 'SIGINT';

/** The part of `process` the shutdown handler uses. Tests pass a fake. */
export interface ShutdownProcess {
  exit(code?: number): never;
  exitCode?: number | string | null;
  prependListener(event: ShutdownSignal, listener: () => void): unknown;
  removeListener(event: ShutdownSignal, listener: () => void): unknown;
}

export interface InstallShutdownOptions {
  /**
   * Longest wait after the signal before the process exits anyway. Keep it below the time the
   * platform waits before it kills the process (Docker: 10s by default; Railway: 0s unless
   * `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` is set). Default: 8000.
   *
   * It bounds the whole shutdown, HTTP requests included: a request or a streaming response
   * (server-sent events) still open at the deadline is cut off. When jobs and `drain` hooks are
   * done by then, the `exit` hooks still run, for at most 2 more seconds; allow for that in the
   * time the platform gives. When work is still running, they are skipped and the exit code is 1.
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

/** Time the `exit` hooks get when they start at the deadline. */
const EXIT_HOOKS_GRACE_MS = 2000;

export interface OnShutdownOptions {
  /**
   * - `drain` (default): starts right at the signal, in parallel with running jobs and with HTTP
   *   requests still in flight. For flushing a buffer or stopping a consumer. Do not close a
   *   client here that requests or jobs still use.
   * - `exit`: runs last, one hook at a time, the newest registration first (a queue registered
   *   after the database client it writes to is closed before that client), after jobs and
   *   `drain` hooks have settled and the server has asked to exit (requests are finished). For
   *   closing database and cache clients. At the deadline they run only when jobs and `drain`
   *   hooks are done, and get 2 seconds in total.
   */
  phase?: 'drain' | 'exit';
}

/**
 * Registers work to finish before the process exits. Returns a function that removes the hook.
 * It takes effect only after {@link installShutdown} was called.
 *
 * `name` is unique per process: registering it again replaces the earlier hook (a dev-server
 * reload). A `drain` hook registered after shutdown started does not run.
 */
export function onShutdown(name: string, run: () => unknown, options: OnShutdownOptions = {}): () => void {
  const { hooks } = getRegistry();
  const hook = { name, run, phase: options.phase ?? 'drain' };
  hooks.delete(name); // so the replacement moves to the end of the order
  hooks.set(name, hook);
  return () => {
    if (hooks.get(name) === hook) hooks.delete(name);
  };
}

/**
 * Makes the process wait for running jobs and shutdown hooks when it receives SIGTERM or SIGINT.
 * Call it once from the app's `instrumentation.ts` (Node.js runtime only). A second call is ignored.
 *
 * On the signal it stops the job timers, aborts the signal of running jobs, starts the `drain`
 * hooks, and holds back `process.exit` until both of these are true, or the deadline passes:
 *   1. running jobs and `drain` hooks have settled;
 *   2. something called `process.exit` (a Next.js server does, after it closed the HTTP server and
 *      finished the requests in flight), or `exitWhenDrained` is set.
 * Then it runs the `exit` hooks and exits.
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
    const drainHooks = [...registry.hooks.values()].filter((hook) => hook.phase === 'drain');
    const startedAt = Date.now();
    let drained = false;
    let exitRequested = options.exitWhenDrained === true;
    let exitCode: number | undefined;
    let exited = false;
    let closing = false;

    const exit = (code: number) => {
      if (exited) return;
      exited = true;
      clearTimeout(deadline);
      realExit(code);
    };
    const runHook = async (hook: { name: string; run: () => unknown }) => {
      try {
        await hook.run();
      } catch (error) {
        logger.error(`[jobs] shutdown hook "${hook.name}" failed`, errorMeta(error));
      }
    };
    const runExitHooks = async () => {
      // Read now, not at the signal: hooks added or removed during the drain count.
      const exitHooks = [...registry.hooks.values()].filter((hook) => hook.phase === 'exit').reverse();
      for (const hook of exitHooks) await runHook(hook);
    };
    const exitIfReady = () => {
      if (!drained || !exitRequested || closing) return;
      closing = true;
      void runExitHooks().then(() => exit(exitCode ?? SIGNAL_EXIT_CODE[signal]));
    };

    const deadline = setTimeout(() => {
      if (!drained) {
        logger.error('[jobs] shutdown deadline passed with work still running', { deadlineMs });
        exit(1);
        return;
      }
      const code = () => exitCode ?? SIGNAL_EXIT_CODE[signal];
      if (closing) {
        exit(code()); // the exit hooks had their turn and one of them hangs
        return;
      }
      // Jobs are done; only the exit call is missing (e.g. a client holds a connection open).
      // Close the clients anyway, within a short limit.
      closing = true;
      logger.warn('[jobs] shutdown deadline passed with connections still open', { deadlineMs });
      const grace = setTimeout(() => exit(code()), EXIT_HOOKS_GRACE_MS);
      void runExitHooks().then(() => {
        clearTimeout(grace);
        exit(code());
      });
    }, deadlineMs);

    proc.exit = ((code?: number) => {
      // Like process.exit: without an argument the code is process.exitCode, or 0.
      if (exitCode === undefined) exitCode = code ?? (typeof proc.exitCode === 'number' ? proc.exitCode : 0);
      exitRequested = true;
      exitIfReady();
      return undefined as never;
    }) as ShutdownProcess['exit'];

    registry.shutdown.abort(); // stops timers and aborts the signal of running jobs
    const jobs = [...registry.inflight];
    logger.info(`[jobs] ${signal} received, draining`, { jobs: jobs.length, hooks: registry.hooks.size, deadlineMs });

    const hookRuns = drainHooks.map(runHook);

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
