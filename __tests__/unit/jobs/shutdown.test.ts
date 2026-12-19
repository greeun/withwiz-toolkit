import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getJobsStatus,
  installShutdown,
  JobShutdownError,
  onShutdown,
  resetJobs,
  runExclusive,
  startJob,
  type JobLogger,
  type ShutdownProcess,
} from '../../../src/core/jobs';

const logger: JobLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

type Signal = 'SIGTERM' | 'SIGINT';

/** Stands in for `process`: records exit codes and lets a test deliver signals. */
function fakeProcess() {
  const listeners: Record<Signal, Array<() => void>> = { SIGTERM: [], SIGINT: [] };
  const exits: Array<number | undefined> = [];
  const proc = {
    exit: ((code?: number) => {
      exits.push(code);
      return undefined as never;
    }) as ShutdownProcess['exit'],
    prependListener: (event: Signal, listener: () => void) => listeners[event].unshift(listener),
    removeListener: (event: Signal, listener: () => void) => {
      listeners[event] = listeners[event].filter((l) => l !== listener);
    },
    on: (event: Signal, listener: () => void) => listeners[event].push(listener),
    emit: (event: Signal) => [...listeners[event]].forEach((listener) => listener()),
  };
  return { proc, exits, listeners };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('installShutdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetJobs();
    vi.useRealTimers();
  });

  it('holds back process.exit until the running job has settled', async () => {
    const { proc, exits } = fakeProcess();
    const gate = deferred();
    installShutdown({ process: proc, logger });
    void runExclusive('a', () => gate.promise, { logger });

    proc.emit('SIGTERM');
    proc.exit(143); // what a Next.js server does once requests in flight are finished
    await vi.advanceTimersByTimeAsync(1000);
    expect(exits).toEqual([]);

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
  });

  it('waits for the exit call even after the drain ended', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(1000); // nothing to drain, but requests may still be in flight
    expect(exits).toEqual([]);

    proc.exit(143);
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
  });

  it('exits as soon as the drain ends when exitWhenDrained is set', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, exitWhenDrained: true });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
  });

  it('uses the signal exit code for SIGINT', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, exitWhenDrained: true });

    proc.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([130]);
  });

  it('aborts the signal of a running job with JobShutdownError', async () => {
    const { proc } = fakeProcess();
    const gate = deferred();
    let signal!: AbortSignal;
    installShutdown({ process: proc, logger });
    void runExclusive(
      'a',
      (s) => {
        signal = s;
        return gate.promise;
      },
      { logger },
    );

    proc.emit('SIGTERM');
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(JobShutdownError);
    gate.resolve();
  });

  it('stops job timers and refuses new runs once shutdown started', async () => {
    const { proc } = fakeProcess();
    const run = vi.fn();
    installShutdown({ process: proc, logger });
    startJob({ name: 'a', everyMs: 1000, run, logger });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(5000);

    expect(run).not.toHaveBeenCalled();
    expect((await runExclusive('b', run, { logger })).status).toBe('skipped');
    expect(getJobsStatus().shuttingDown).toBe(true);
  });

  it('runs shutdown hooks and waits for them', async () => {
    const { proc, exits } = fakeProcess();
    const gate = deferred();
    const hook = vi.fn(() => gate.promise);
    installShutdown({ process: proc, logger, exitWhenDrained: true });
    onShutdown('flush', hook);

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(1000);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(exits).toEqual([]);

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
  });

  it('runs exit hooks last, newest first, after the exit call', async () => {
    const { proc, exits } = fakeProcess();
    const order: string[] = [];
    const gate = deferred();
    installShutdown({ process: proc, logger });
    onShutdown('close-db', () => void order.push('close-db'), { phase: 'exit' });
    onShutdown('close-cache', () => void order.push('close-cache'), { phase: 'exit' });
    onShutdown('flush', async () => {
      await gate.promise;
      order.push('flush');
    });

    proc.emit('SIGTERM');
    gate.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(order).toEqual(['flush']); // requests may still be in flight: clients stay open

    proc.exit(143);
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['flush', 'close-cache', 'close-db']);
    expect(exits).toEqual([143]);
  });

  it('runs exit hooks at the deadline when only the exit call is missing', async () => {
    const { proc, exits } = fakeProcess();
    const close = vi.fn();
    installShutdown({ process: proc, logger, deadlineMs: 2000 });
    onShutdown('close-db', close, { phase: 'exit' });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(1999);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exits).toEqual([143]);
  });

  it('gives exit hooks that start at the deadline 2 seconds', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, deadlineMs: 2000 });
    onShutdown('close-db', () => new Promise(() => undefined), { phase: 'exit' });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(3999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([143]);
  });

  it('skips exit hooks when work is still running at the deadline', async () => {
    const { proc, exits } = fakeProcess();
    const close = vi.fn();
    installShutdown({ process: proc, logger, deadlineMs: 2000 });
    onShutdown('close-db', close, { phase: 'exit' });
    void runExclusive('stuck', () => new Promise(() => undefined), { logger });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(5000);
    expect(close).not.toHaveBeenCalled();
    expect(exits).toEqual([1]);
  });

  it('does not run a removed hook', async () => {
    const { proc } = fakeProcess();
    const hook = vi.fn();
    installShutdown({ process: proc, logger, exitWhenDrained: true });
    onShutdown('flush', hook)();

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(hook).not.toHaveBeenCalled();
  });

  it('still exits when a hook fails', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, exitWhenDrained: true });
    onShutdown('bad', () => Promise.reject(new Error('boom')));

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
    expect(logger.error).toHaveBeenCalled();
  });

  it('exits with 1 at the deadline when work is still running', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, deadlineMs: 2000 });
    void runExclusive('a', () => new Promise(() => {}), { logger });

    proc.emit('SIGTERM');
    proc.exit(143);
    await vi.advanceTimersByTimeAsync(1999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([1]);
  });

  it('exits with the signal code at the deadline when only the exit call is missing', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, logger, deadlineMs: 2000 });

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(2000);
    expect(exits).toEqual([143]);
  });

  it('handles a repeated signal once and exits once', async () => {
    const { proc, exits } = fakeProcess();
    const hook = vi.fn();
    installShutdown({ process: proc, logger, exitWhenDrained: true, deadlineMs: 2000 });
    onShutdown('flush', hook);

    proc.emit('SIGTERM');
    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(5000);

    expect(hook).toHaveBeenCalledTimes(1);
    expect(exits).toEqual([143]);
  });

  it('keeps the first exit code when exit is called more than once', async () => {
    const { proc, exits } = fakeProcess();
    const gate = deferred();
    installShutdown({ process: proc, logger });
    onShutdown('flush', () => gate.promise);

    proc.emit('SIGTERM');
    proc.exit(143);
    proc.exit(0);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([143]);
  });

  it('is in place before a listener that was registered earlier', async () => {
    const { proc, exits } = fakeProcess();
    const gate = deferred();
    proc.on('SIGTERM', () => proc.exit(0)); // an app listener that exits on its own
    installShutdown({ process: proc, logger });
    onShutdown('flush', () => gate.promise);

    proc.emit('SIGTERM');
    expect(exits).toEqual([]); // held back instead of exiting at once

    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(exits).toEqual([0]);
  });

  it('ignores a second install', () => {
    const { proc, listeners } = fakeProcess();
    installShutdown({ process: proc, logger });
    installShutdown({ process: proc, logger });

    expect(listeners.SIGTERM).toHaveLength(1);
  });

  it('registers no listener until it is installed', () => {
    const { listeners } = fakeProcess();
    onShutdown('flush', () => undefined);

    expect(listeners.SIGTERM).toHaveLength(0);
  });

  it('replaces a hook registered again under the same name', async () => {
    const { proc } = fakeProcess();
    const first = vi.fn();
    const second = vi.fn();
    installShutdown({ process: proc, exitWhenDrained: true, logger });
    const removeFirst = onShutdown('flush', first);
    onShutdown('flush', second);
    removeFirst(); // the handle of a replaced hook must not remove its replacement

    proc.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('runs an exit hook registered after the signal and skips one removed after it', async () => {
    const { proc, exits } = fakeProcess();
    const late = vi.fn();
    const removed = vi.fn();
    installShutdown({ process: proc, logger });
    const remove = onShutdown('removed', removed, { phase: 'exit' });

    proc.emit('SIGTERM');
    onShutdown('late', late, { phase: 'exit' });
    remove();
    proc.exit(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(late).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();
    expect(exits).toEqual([0]);
  });

  it('exits with process.exitCode, or 0, when exit is called without a code', async () => {
    const first = fakeProcess();
    installShutdown({ process: first.proc, logger });
    first.proc.emit('SIGTERM');
    first.proc.exit();
    await vi.advanceTimersByTimeAsync(0);
    expect(first.exits).toEqual([0]);

    resetJobs();
    const second = fakeProcess();
    (second.proc as ShutdownProcess).exitCode = 3;
    installShutdown({ process: second.proc, logger });
    second.proc.emit('SIGTERM');
    second.proc.exit();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.exits).toEqual([3]);
  });

  it('exits at the deadline with the requested code when an exit hook hangs', async () => {
    const { proc, exits } = fakeProcess();
    installShutdown({ process: proc, deadlineMs: 2000, logger });
    onShutdown('close-db', () => new Promise(() => undefined), { phase: 'exit' });

    proc.emit('SIGTERM');
    proc.exit(143);
    await vi.advanceTimersByTimeAsync(1999);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([143]);
  });

  it('starts no job once shutdown has begun', async () => {
    const { proc } = fakeProcess();
    const run = vi.fn();
    installShutdown({ process: proc, logger });
    proc.emit('SIGTERM');

    startJob({ name: 'late', everyMs: 100, run, logger });
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).not.toHaveBeenCalled();
    expect(getJobsStatus().jobs.find((job) => job.name === 'late')).toBeUndefined();
  });

  it('gives up a lock that is still being taken when shutdown starts', async () => {
    const { proc } = fakeProcess();
    const fn = vi.fn();
    const release = vi.fn();
    const lock = deferred();
    installShutdown({ process: proc, logger });
    const run = runExclusive('a', fn, { lock: () => lock.promise.then(() => release), logger });
    await vi.advanceTimersByTimeAsync(0);

    proc.emit('SIGTERM');
    expect((await run).status).toBe('skipped');
    expect(fn).not.toHaveBeenCalled();

    lock.resolve(); // the lock arrives late: it is released at once
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
