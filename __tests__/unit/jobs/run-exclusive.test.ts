import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getJobsStatus,
  JobTimeoutError,
  resetJobs,
  runExclusive,
  type JobLogger,
} from '../../../src/core/jobs';

const logger: JobLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const statusOf = (name: string) => getJobsStatus().jobs.find((job) => job.name === name);

describe('runExclusive', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetJobs();
    vi.useRealTimers();
  });

  it('runs the function and reports ok', async () => {
    const fn = vi.fn();
    const result = await runExclusive('a', fn, { logger });

    expect(result.status).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(statusOf('a')).toMatchObject({ runs: 1, failures: 0, running: false, lastStatus: 'ok' });
  });

  it('skips a run while the previous run of the same name is in flight', async () => {
    const gate = deferred();
    const fn = vi.fn(() => gate.promise);

    const first = runExclusive('a', fn, { logger });
    const second = await runExclusive('a', fn, { logger });

    expect(second.status).toBe('skipped');
    expect(fn).toHaveBeenCalledTimes(1);

    gate.resolve();
    expect((await first).status).toBe('ok');
    expect(statusOf('a')).toMatchObject({ runs: 1, skips: 1 });

    expect((await runExclusive('a', fn, { logger })).status).toBe('ok');
  });

  it('does not let different names block each other', async () => {
    const gate = deferred();
    const first = runExclusive('a', () => gate.promise, { logger });
    const other = await runExclusive('b', () => undefined, { logger });

    expect(other.status).toBe('ok');
    gate.resolve();
    await first;
  });

  it('reports a thrown error as failed without throwing', async () => {
    const error = new Error('boom');
    const result = await runExclusive('a', () => Promise.reject(error), { logger });

    expect(result).toMatchObject({ status: 'failed', error });
    expect(statusOf('a')).toMatchObject({ failures: 1, consecutiveFailures: 1, lastError: 'boom' });
    expect(logger.error).toHaveBeenCalled();
  });

  it('clears the failure streak after a successful run', async () => {
    await runExclusive('a', () => Promise.reject(new Error('boom')), { logger });
    await runExclusive('a', () => undefined, { logger });

    expect(statusOf('a')).toMatchObject({ failures: 1, consecutiveFailures: 0, lastError: undefined });
  });

  it('aborts the signal at the timeout and keeps the slot until the function settles', async () => {
    const gate = deferred();
    let signal!: AbortSignal;
    const run = runExclusive(
      'a',
      (s) => {
        signal = s;
        return gate.promise;
      },
      { logger, timeoutMs: 1000 },
    );

    await vi.advanceTimersByTimeAsync(1000);
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(JobTimeoutError);

    // The function has not returned yet, so a new run must still be refused.
    expect((await runExclusive('a', () => undefined, { logger })).status).toBe('skipped');

    gate.resolve();
    expect((await run).status).toBe('timeout');
    expect((await runExclusive('a', () => undefined, { logger })).status).toBe('ok');
  });

  it('logs and records the timeout when it passes, even if the function never settles', async () => {
    const onTimeout = vi.fn();
    void runExclusive('a', () => new Promise(() => {}), { logger, timeoutMs: 1000, onTimeout });

    await vi.advanceTimersByTimeAsync(1000);

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('timed out'), { timeoutMs: 1000 });
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(statusOf('a')).toMatchObject({ running: true, lastStatus: 'timeout' });
    expect(statusOf('a')?.lastError).toMatch(/timed out/);
  });

  it('reports locked and does not run when the lock is held elsewhere', async () => {
    const fn = vi.fn();
    const result = await runExclusive('a', fn, { logger, lock: async () => null });

    expect(result.status).toBe('locked');
    expect(fn).not.toHaveBeenCalled();
    expect(statusOf('a')).toMatchObject({ runs: 0, skips: 1, failures: 0 });
  });

  it('releases the lock after success and after failure', async () => {
    const release = vi.fn();
    const lock = async () => release;

    await runExclusive('a', () => undefined, { logger, lock });
    await runExclusive('a', () => Promise.reject(new Error('boom')), { logger, lock });

    expect(release).toHaveBeenCalledTimes(2);
  });

  it('reports failed when taking the lock throws', async () => {
    const fn = vi.fn();
    const result = await runExclusive('a', fn, { logger, lock: () => Promise.reject(new Error('db down')) });

    expect(result.status).toBe('failed');
    expect(fn).not.toHaveBeenCalled();
    expect(statusOf('a')?.running).toBe(false);
  });

  it('still reports the run result when releasing the lock throws', async () => {
    const lock = async () => () => Promise.reject(new Error('gone'));
    const result = await runExclusive('a', () => undefined, { logger, lock });

    expect(result.status).toBe('ok');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('times out while the lock is still being taken', async () => {
    const fn = vi.fn();
    const onTimeout = vi.fn();
    const signals: AbortSignal[] = [];
    const run = runExclusive('a', fn, {
      timeoutMs: 500,
      onTimeout,
      logger,
      lock: (signal) => {
        signals.push(signal);
        return new Promise(() => undefined);
      },
    });

    await vi.advanceTimersByTimeAsync(500);
    const result = await run;
    expect(result.status).toBe('timeout');
    expect(result.error).toBeInstanceOf(JobTimeoutError);
    expect(fn).not.toHaveBeenCalled();
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(signals[0].aborted).toBe(true);
    expect(statusOf('a')).toMatchObject({ running: false, lastStatus: 'timeout', failures: 1 });
  });

  it('does not wait for ever for a lock release', async () => {
    const run = runExclusive('a', () => undefined, { logger, lock: async () => () => new Promise<void>(() => undefined) });

    await vi.advanceTimersByTimeAsync(5000);
    expect((await run).status).toBe('ok');
    expect(statusOf('a')).toMatchObject({ running: false });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('lock release still pending'), expect.anything());
  });

  it('logs an error thrown by onTimeout and still reports the timeout', async () => {
    const gate = deferred();
    const run = runExclusive('a', () => gate.promise, {
      timeoutMs: 100,
      logger,
      onTimeout: () => {
        throw new Error('boom');
      },
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('onTimeout failed'), expect.anything());
    gate.resolve();
    expect((await run).status).toBe('timeout');
  });

  it('keeps the last finished status when a later call is skipped', async () => {
    const gate = deferred();
    const run = runExclusive('a', () => gate.promise, { timeoutMs: 100, logger });
    await vi.advanceTimersByTimeAsync(100);

    expect((await runExclusive('a', () => undefined, { logger })).status).toBe('skipped');
    expect(statusOf('a')).toMatchObject({ lastStatus: 'timeout', skips: 1 });
    expect(statusOf('a')?.lastSkippedAt).toBeDefined();
    gate.resolve();
    await run;
  });

  it('treats a timeout longer than a timer can hold as the longest timer', async () => {
    const result = await runExclusive('a', () => undefined, { timeoutMs: 2 ** 40, logger });
    expect(result.status).toBe('ok');
    expect(logger.error).not.toHaveBeenCalled();
  });
});
