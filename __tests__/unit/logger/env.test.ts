import { describe, expect, it } from 'vitest';
import { resolveLogLevel, resolveLoggerConfig } from '../../../src/core/logger/env';

describe('resolveLoggerConfig', () => {
  it('uses defaults when nothing is set', () => {
    expect(resolveLoggerConfig({})).toEqual({
      level: 'info',
      dir: './logs',
      file: 'app.log',
      fileEnabled: false,
      consoleEnabled: true,
    });
  });

  it('reads LOG_* variables', () => {
    expect(
      resolveLoggerConfig({
        LOG_LEVEL: 'debug',
        LOG_DIR: '/tmp/logs',
        LOG_FILE: 'web.log',
        LOG_FILE_ENABLED: 'TRUE',
        LOG_CONSOLE_ENABLED: 'false',
      }),
    ).toEqual({ level: 'debug', dir: '/tmp/logs', file: 'web.log', fileEnabled: true, consoleEnabled: false });
  });

  it('LOG_PATH overrides LOG_DIR and LOG_FILE', () => {
    const cfg = resolveLoggerConfig({ LOG_PATH: '/var/log/app/server.log', LOG_DIR: './ignored', LOG_FILE: 'ignored.log' });
    expect(cfg.dir).toBe('/var/log/app');
    expect(cfg.file).toBe('server.log');
  });

  it('splits a LOG_PATH at the root or without a directory', () => {
    expect(resolveLoggerConfig({ LOG_PATH: '/server.log' })).toMatchObject({ dir: '/', file: 'server.log' });
    expect(resolveLoggerConfig({ LOG_PATH: 'server.log' })).toMatchObject({ dir: '.', file: 'server.log' });
  });

  it('ignores a LOG_PATH that ends with a slash', () => {
    expect(resolveLoggerConfig({ LOG_PATH: '/var/log/', LOG_DIR: '/d', LOG_FILE: 'f.log' })).toMatchObject({
      dir: '/d',
      file: 'f.log',
    });
  });

  it('treats blank values as unset', () => {
    expect(resolveLoggerConfig({ LOG_LEVEL: ' ', LOG_DIR: '', LOG_FILE_ENABLED: ' ', LOG_CONSOLE_ENABLED: '' })).toEqual({
      level: 'info',
      dir: './logs',
      file: 'app.log',
      fileEnabled: false,
      consoleEnabled: true,
    });
  });
});

describe('resolveLogLevel', () => {
  it('defaults to info and trims LOG_LEVEL', () => {
    expect(resolveLogLevel({})).toBe('info');
    expect(resolveLogLevel({ LOG_LEVEL: ' warn ' })).toBe('warn');
  });
});
