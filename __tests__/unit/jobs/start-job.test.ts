import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getJobsStatus, resetJobs, startJob, type JobLogger, type JobRunResult } from '../../../src/core/jobs';

const logger: JobLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const statusOf = (name: string) => getJobsStatus().jobs.find((job) => job.name === name);

describe('startJob', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetJobs();
    vi.useRealTimers();
  });

  it('runs first after everyMs by default, then every everyMs', async () => {
    const run = vi.fn();
    startJob({ name: 'a', everyMs: 1000, run, logger });

    await vi.advanceTimersByTimeAsync(999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('honours firstDelayMs', async () => {
    const run = vi.fn();
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, run, logger });

    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('starts nothing when disabled', async () => {
    const run = vi.fn();
    startJob({ name: 'a', everyMs: 1000, enabled: false, run, logger });

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('a')).toBeUndefined();
  });

  it('never overlaps: a run longer than everyMs is followed at once, not in parallel', async () => {
    let active = 0;
    let maxActive = 0;
    const run = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      active--;
    });
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, run, logger });

    await vi.advanceTimersByTimeAsync(2499);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // the first run ends and the next is armed with no delay
    await vi.advanceTimersByTimeAsync(1); // fake timers fire a 0ms timer on the next millisecond
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
  });

  it('measures everyMs from the start of a run', async () => {
    const run = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, run, logger });

    await vi.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps running after a failure', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, run, logger });

    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(statusOf('a')).toMatchObject({ failures: 1, consecutiveFailures: 0 });
  });

  it('backs off after consecutive failures and returns to everyMs after a success', async () => {
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('1'))
      .mockRejectedValueOnce(new Error('2'))
      .mockResolvedValue(undefined);
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, backoff: { maxMs: 3000 }, run, logger });

    await vi.advanceTimersByTimeAsync(0); // run 1 fails -> next in 2000
    await vi.advanceTimersByTimeAsync(1999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // run 2 fails -> 4000 capped to 3000
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1); // run 3 ok -> next in 1000
    expect(run).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('keeps ticking and logs skips while a timed-out run is stuck, then resumes', async () => {
    let release!: () => void;
    const run = vi
      .fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
      .mockResolvedValue(undefined);
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, timeoutMs: 500, run, logger });

    await vi.advanceTimersByTimeAsync(3500); // timeout at 500, skipped ticks at 1500, 2500, 3500
    expect(run).toHaveBeenCalledTimes(1);
    expect(statusOf('a')).toMatchObject({ running: true, skips: 3 });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('skipped'));

    release();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    expect(statusOf('a')).toMatchObject({ lastStatus: 'ok', consecutiveFailures: 0 });
  });

  it('adds jitter to each delay', async () => {
    const run = vi.fn();
    startJob({ name: 'a', everyMs: 1000, jitterMs: 500, random: () => 0.5, run, logger });

    await vi.advanceTimersByTimeAsync(1249);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('uses nextDelayMs when given', async () => {
    const run = vi.fn();
    const seen: Array<JobRunResult | undefined> = [];
    startJob({
      name: 'a',
      everyMs: 0,
      nextDelayMs: (last) => {
        seen.push(last);
        return 700;
      },
      run,
      logger,
    });

    await vi.advanceTimersByTimeAsync(700);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(700);
    expect(run).toHaveBeenCalledTimes(2);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toMatchObject({ status: 'ok' });
  });

  it('stops when the handle is stopped', async () => {
    const run = vi.fn();
    const job = startJob({ name: 'a', everyMs: 1000, run, logger });

    await vi.advanceTimersByTimeAsync(1000);
    job.stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(run).toHaveBeenCalledTimes(1);
    expect(statusOf('a')).toMatchObject({ scheduled: false, nextRunAt: undefined });
  });

  it('replaces a job started again under the same name', async () => {
    const first = vi.fn();
    const second = vi.fn();
    startJob({ name: 'a', everyMs: 1000, run: first, logger });
    startJob({ name: 'a', everyMs: 1000, run: second, logger });

    await vi.advanceTimersByTimeAsync(3000);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(3);
  });

  it('rejects a non-positive everyMs', () => {
    expect(() => startJob({ name: 'a', everyMs: 0, run: () => undefined, logger })).toThrow(/everyMs/);
  });

  it('reports the schedule in the status', () => {
    startJob({ name: 'a', everyMs: 1000, run: () => undefined, logger });

    expect(statusOf('a')).toMatchObject({ scheduled: true, running: false, runs: 0 });
    expect(statusOf('a')?.nextRunAt).toBeDefined();
  });

  it('sleeps a delay longer than a timer can hold in parts', async () => {
    const run = vi.fn();
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    startJob({ name: 'a', everyMs: thirtyDays, run, logger });

    await vi.advanceTimersByTimeAsync(thirtyDays - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('falls back to everyMs when nextDelayMs returns NaN or throws', async () => {
    const run = vi.fn();
    const nextDelayMs = vi
      .fn()
      .mockReturnValueOnce(Number.NaN)
      .mockImplementationOnce(() => {
        throw new Error('boom');
      })
      .mockReturnValue(1000);
    startJob({ name: 'a', everyMs: 1000, nextDelayMs, run, logger });

    await vi.advanceTimersByTimeAsync(999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('not a finite number'), expect.anything());
    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('nextDelayMs failed'), expect.anything());
    expect(() => getJobsStatus()).not.toThrow();
  });

  it('rejects an everyMs that is not finite', () => {
    expect(() => startJob({ name: 'a', everyMs: Number.NaN, run: () => undefined, logger })).toThrow();
    expect(() => startJob({ name: 'a', everyMs: Infinity, run: () => undefined, logger })).toThrow();
  });

  it('keeps ticking when the lock never answers', async () => {
    const run = vi.fn();
    const lock = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValue(() => undefined);
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, timeoutMs: 500, lock, run, logger });

    await vi.advanceTimersByTimeAsync(500);
    expect(statusOf('a')).toMatchObject({ lastStatus: 'timeout', running: false });
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(statusOf('a')).toMatchObject({ lastStatus: 'ok' });
  });

  it('uses nextDelayMs, not everyMs, to reschedule after a timeout', async () => {
    const run = vi.fn(() => new Promise<void>(() => undefined));
    startJob({ name: 'a', everyMs: 1000, firstDelayMs: 0, timeoutMs: 100, nextDelayMs: () => 60_000, run, logger });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(statusOf('a')).toMatchObject({ skips: 0, lastStatus: 'timeout' });
    await vi.advanceTimersByTimeAsync(30_100);
    expect(statusOf('a')).toMatchObject({ skips: 1, lastStatus: 'timeout' });
  });

  it('stops the earlier job when the same name is started again as disabled', async () => {
    const run = vi.fn();
    startJob({ name: 'a', everyMs: 1000, run, logger });
    startJob({ name: 'a', everyMs: 1000, enabled: false, run, logger });

    await vi.advanceTimersByTimeAsync(5000);
    expect(run).not.toHaveBeenCalled();
    expect(statusOf('a')).toMatchObject({ scheduled: false });
  });
});
