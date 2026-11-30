/**
 * Logger configuration from environment variables.
 *
 * Usage (a side-effect module imported first by the app's `instrumentation.ts`):
 *   import { initializeLogger } from '@withwiz/toolkit/core/logger/config';
 *   import { resolveLoggerConfig } from '@withwiz/toolkit/core/logger/env';
 *   initializeLogger(resolveLoggerConfig());
 *
 * Call it before anything imports the logger: the logger reads its configuration once, when its
 * module is evaluated, and a later `initializeLogger()` is ignored.
 *
 * Environment variables (all optional):
 *   LOG_LEVEL            error | warn | info | http | debug        (default: info)
 *   LOG_CONSOLE_ENABLED  true | false                              (default: true)
 *   LOG_FILE_ENABLED     true | false                              (default: false)
 *   LOG_DIR              log directory                             (default: ./logs)
 *   LOG_FILE             log file name, rotated daily              (default: app.log)
 *   LOG_PATH             full path; wins over LOG_DIR and LOG_FILE (default: empty)
 *
 * Edge safe: no `fs`/`path` import, so it can sit in an `instrumentation.ts` that is also
 * compiled for the edge runtime.
 */
import type { ResolvedLoggerConfig } from './config';

/** Environment map. `process.env` satisfies it. */
export type LoggerEnv = Record<string, string | undefined>;

function readBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  return value.trim().toLowerCase() === 'true';
}

function splitLogPath(logPath: string): { dir: string; file: string } | null {
  const idx = logPath.lastIndexOf('/');
  const file = logPath.slice(idx + 1);
  if (!file) return null;
  const dir = idx > 0 ? logPath.slice(0, idx) : idx === 0 ? '/' : '.';
  return { dir, file };
}

/**
 * Effective log level: `LOG_LEVEL`, otherwise `info`.
 *
 * Development also defaults to `info`: at `debug` the response logger dumps every request and
 * response body, which buries warnings and errors. Set `LOG_LEVEL=debug` when you need the dump.
 */
export function resolveLogLevel(env: LoggerEnv = process.env): string {
  return env.LOG_LEVEL?.trim() || 'info';
}

/** Logger configuration for `initializeLogger()`, read from `LOG_*` variables. */
export function resolveLoggerConfig(env: LoggerEnv = process.env): ResolvedLoggerConfig {
  const fromPath = env.LOG_PATH?.trim() ? splitLogPath(env.LOG_PATH.trim()) : null;
  return {
    level: resolveLogLevel(env),
    dir: fromPath?.dir ?? (env.LOG_DIR?.trim() || './logs'),
    file: fromPath?.file ?? (env.LOG_FILE?.trim() || 'app.log'),
    fileEnabled: readBool(env.LOG_FILE_ENABLED, false),
    consoleEnabled: readBool(env.LOG_CONSOLE_ENABLED, true),
  };
}
