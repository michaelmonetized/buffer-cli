import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureConfigDir,
  loadAuth,
  saveAuth,
  deleteAuth,
  isAuthenticated,
  getDefaultConfig,
  loadConfig,
  saveConfig,
  updateConfig,
  loadProfilesCache,
  saveProfilesCache,
  isProfilesCacheStale,
  paths
} from '../src/lib/config.js';
import type { ProfilesCache } from '../src/lib/types.js';

describe('buffer-cli config', () => {
  let tempDir: string;
  let originalConfigEnv: string | undefined;

  beforeEach(() => {
    originalConfigEnv = process.env.BUFFER_CLI_CONFIG;
    tempDir = mkdtempSync(join(tmpdir(), 'buffer-cli-config-test-'));
    process.env.BUFFER_CLI_CONFIG = tempDir;
  });

  afterEach(() => {
    if (originalConfigEnv === undefined) {
      delete process.env.BUFFER_CLI_CONFIG;
    } else {
      process.env.BUFFER_CLI_CONFIG = originalConfigEnv;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves paths dynamically from BUFFER_CLI_CONFIG and enforces 0o700 dirs', () => {
    ensureConfigDir();
    expect(paths.CONFIG_DIR).toBe(tempDir);
    expect(paths.AUTH_FILE).toBe(join(tempDir, 'auth.json'));
    expect(statSync(paths.CONFIG_DIR).mode & 0o777).toBe(0o700);
    expect(statSync(paths.CACHE_DIR).mode & 0o777).toBe(0o700);
  });

  it('saves, loads, and deletes auth with strict 0o600 permissions even when overwriting 0o644', () => {
    ensureConfigDir();
    writeFileSync(paths.AUTH_FILE, '{}', { mode: 0o644 });

    saveAuth({
      access_token: 'test-access-token',
      refresh_token: 'test-refresh-token',
      token_expires: false
    });

    expect(statSync(paths.AUTH_FILE).mode & 0o777).toBe(0o600);
    expect(loadAuth()).toEqual({
      access_token: 'test-access-token',
      refresh_token: 'test-refresh-token',
      token_expires: false
    });
    expect(isAuthenticated()).toBe(true);

    deleteAuth();
    expect(existsSync(paths.AUTH_FILE)).toBe(false);
    expect(loadAuth()).toBeNull();
    // Deleting again is safe (no ENOENT throw)
    expect(() => deleteAuth()).not.toThrow();
  });

  it('treats epoch-0, past timestamps, whitespace tokens, and non-object JSON as unauthenticated', () => {
    saveAuth({ access_token: 'test-token', refresh_token: '', token_expires: 0 });
    expect(isAuthenticated()).toBe(false);

    saveAuth({
      access_token: 'test-token',
      refresh_token: '',
      token_expires: Math.floor(Date.now() / 1000) - 10
    });
    expect(isAuthenticated()).toBe(false);

    saveAuth({
      access_token: 'test-token',
      refresh_token: '',
      token_expires: Math.floor(Date.now() / 1000) + 3600
    });
    expect(isAuthenticated()).toBe(true);

    saveAuth({ access_token: '   ', refresh_token: '', token_expires: false });
    expect(isAuthenticated()).toBe(false);

    writeFileSync(paths.AUTH_FILE, 'null');
    expect(loadAuth()).toBeNull();
    expect(isAuthenticated()).toBe(false);

    writeFileSync(paths.AUTH_FILE, '[]');
    expect(loadAuth()).toBeNull();
  });

  it('merges defaults on loadConfig and handles corrupt or non-object JSON safely', () => {
    expect(loadConfig()).toEqual(getDefaultConfig());

    ensureConfigDir();
    writeFileSync(paths.CONFIG_FILE, 'null');
    expect(loadConfig()).toEqual(getDefaultConfig());

    writeFileSync(paths.CONFIG_FILE, '{not-json');
    expect(loadConfig()).toEqual(getDefaultConfig());
  });

  it('updates nested keys safely and blocks prototype pollution and invalid paths', () => {
    updateConfig('test_mode', true);
    updateConfig('defaults.publish.enabled', false);
    const loaded = loadConfig();
    expect(loaded.test_mode).toBe(true);
    expect(loaded.defaults.publish.enabled).toBe(false);
    expect(statSync(paths.CONFIG_FILE).mode & 0o777).toBe(0o600);

    // Intermediate null and Array values are safely replaced with objects
    const cfg = loadConfig();
    (cfg as unknown as Record<string, unknown>).customNull = null;
    (cfg as unknown as Record<string, unknown>).customArr = ['a'];
    saveConfig(cfg);
    updateConfig('customNull.nested', 'ok');
    updateConfig('customArr.nested', 'ok');
    const updated = loadConfig() as unknown as Record<string, Record<string, unknown>>;
    expect(updated.customNull.nested).toBe('ok');
    expect(updated.customArr.nested).toBe('ok');

    // Reject prototype pollution on any segment (root, middle, leaf)
    for (const badKey of [
      '__proto__.polluted',
      'a.__proto__.b',
      'a.__proto__',
      'constructor.prototype.polluted',
      'defaults.prototype.x',
      '',
      '.a',
      'a.',
      'a..b'
    ]) {
      expect(() => updateConfig(badKey, true)).toThrow();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('detects fresh, stale, missing, and NaN/corrupt profiles cache timestamps', () => {
    expect(isProfilesCacheStale()).toBe(true);

    const freshCache: ProfilesCache = {
      updated_at: new Date().toISOString(),
      profiles: {}
    };
    saveProfilesCache(freshCache);
    expect(statSync(paths.PROFILES_CACHE_FILE).mode & 0o777).toBe(0o600);
    expect(loadProfilesCache()).toEqual(freshCache);
    expect(isProfilesCacheStale()).toBe(false);

    const staleCache: ProfilesCache = {
      updated_at: new Date(Date.now() - 13 * 60 * 60 * 1000).toISOString(),
      profiles: {}
    };
    saveProfilesCache(staleCache);
    expect(isProfilesCacheStale()).toBe(true);

    const invalidDateCache: ProfilesCache = {
      updated_at: 'not-a-valid-date',
      profiles: {}
    };
    saveProfilesCache(invalidDateCache);
    expect(isProfilesCacheStale()).toBe(true);

    writeFileSync(paths.PROFILES_CACHE_FILE, '[]');
    expect(loadProfilesCache()).toBeNull();
  });
});
