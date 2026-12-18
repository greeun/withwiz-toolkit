/**
 * Process-wide state of the jobs module.
 *
 * It lives on `globalThis` under a `Symbol.for` key, so it survives a dev-server module reload and
 * is shared when a bundle ends up with two copies of this package.
 */
import type { JobLogger, JobRunStatus } from './types';

export interface JobState {
  name: string;
  running: boolean;
  /** Set while a `startJob` timer is armed. */
  scheduled: boolean;
  runs: number;
  skips: number;
  failures: number;
  consecutiveFailures: number;
  lastStatus?: JobRunStatus;
  lastStartedAt?: number;
  lastFinishedAt?: number;
  lastDurationMs?: number;
  lastError?: string;
  nextRunAt?: number;
  /** Stops the `startJob` timer that owns this name. */
  stop?: () => void;
}

export interface ShutdownHook {
  name: string;
  run: () => unknown;
  phase: 'drain' | 'exit';
}

export interface JobsRegistry {
  jobs: Map<string, JobState>;
  /** Runs in flight, awaited by the shutdown drain. */
  inflight: Set<Promise<unknown>>;
  hooks: Set<ShutdownHook>;
  /** Aborted when shutdown starts. Running jobs see it through their own signal. */
  shutdown: AbortController;
  shuttingDown: boolean;
  shutdownInstalled: boolean;
  /** Removes the signal listeners. Used by tests. */
  uninstallShutdown?: () => void;
}

const KEY = Symbol.for('@withwiz/toolkit/jobs');

type GlobalWithRegistry = typeof globalThis & { [KEY]?: JobsRegistry };

export function getRegistry(): JobsRegistry {
  const g = globalThis as GlobalWithRegistry;
  let registry = g[KEY];
  if (!registry) {
    registry = {
      jobs: new Map(),
      inflight: new Set(),
      hooks: new Set(),
      shutdown: new AbortController(),
      shuttingDown: false,
      shutdownInstalled: false,
    };
    g[KEY] = registry;
  }
  return registry;
}

export function getJobState(name: string): JobState {
  const { jobs } = getRegistry();
  let state = jobs.get(name);
  if (!state) {
    state = { name, running: false, scheduled: false, runs: 0, skips: 0, failures: 0, consecutiveFailures: 0 };
    jobs.set(name, state);
  }
  return state;
}

/** Stops every timer, removes the signal listeners and drops all state. For tests. */
export function resetJobs(): void {
  const g = globalThis as GlobalWithRegistry;
  const registry = g[KEY];
  if (!registry) return;
  for (const state of registry.jobs.values()) state.stop?.();
  registry.uninstallShutdown?.();
  delete g[KEY];
}

export const consoleLogger: JobLogger = {
  info: (message, meta) => (meta ? console.info(message, meta) : console.info(message)),
  warn: (message, meta) => (meta ? console.warn(message, meta) : console.warn(message)),
  error: (message, meta) => (meta ? console.error(message, meta) : console.error(message)),
};

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : String(error);
}
