import { getRegistry } from './registry';
import type { JobsStatus } from './types';

const iso = (ms: number | undefined) =>
  ms === undefined || !Number.isFinite(ms) ? undefined : new Date(ms).toISOString();

/** Snapshot of every job seen by this process, for a health or admin endpoint. */
export function getJobsStatus(): JobsStatus {
  const registry = getRegistry();
  return {
    shuttingDown: registry.shuttingDown,
    jobs: [...registry.jobs.values()].map((state) => ({
      name: state.name,
      running: state.running,
      scheduled: state.scheduled,
      runs: state.runs,
      skips: state.skips,
      failures: state.failures,
      consecutiveFailures: state.consecutiveFailures,
      lastStatus: state.lastStatus,
      lastStartedAt: iso(state.lastStartedAt),
      lastFinishedAt: iso(state.lastFinishedAt),
      lastDurationMs: state.lastDurationMs,
      lastError: state.lastError,
      lastSkippedAt: iso(state.lastSkippedAt),
      nextRunAt: iso(state.nextRunAt),
    })),
  };
}
