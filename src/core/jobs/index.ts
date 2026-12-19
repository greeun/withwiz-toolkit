/**
 * Background jobs inside a long-running Node.js process, such as a self-hosted Next.js server.
 *
 * Usage (from the app's `instrumentation.ts`, Node.js runtime only):
 *   import { installShutdown, startJob } from '@withwiz/toolkit/core/jobs';
 *   installShutdown({ logger });
 *   startJob({ name: 'purge', everyMs: 60_000, timeoutMs: 30_000, logger, run: (signal) => purge(signal) });
 *
 * Importing this module starts nothing and registers no listener. It imports no Node.js built-in,
 * so it can sit in a module that is also compiled for the edge runtime.
 *
 * Jobs run in the server process. They stop when it stops and nothing runs while it is down, so
 * keep whatever a job needs to resume in the database, and make each job safe to run twice.
 */
export { runExclusive } from './run-exclusive';
export { startJob, type JobHandle, type StartJobOptions } from './start-job';
export {
  installShutdown,
  onShutdown,
  type InstallShutdownOptions,
  type OnShutdownOptions,
  type ShutdownProcess,
} from './shutdown';
export { getJobsStatus } from './status';
export { resetJobs } from './registry';
export {
  JobShutdownError,
  JobTimeoutError,
  type JobFn,
  type JobLock,
  type JobLockRelease,
  type JobLogger,
  type JobRunResult,
  type JobRunStatus,
  type JobsStatus,
  type JobStatus,
  type RunExclusiveOptions,
} from './types';
