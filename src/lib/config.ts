/**
 * Configuration management for buffer-cli
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  rmSync,
  renameSync
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config, AuthConfig, ProfilesCache, StatusConfig } from './types.js';

// =============================================================================
// CONSTANTS & HELPERS
// =============================================================================

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolve configuration paths dynamically from BUFFER_CLI_CONFIG or ~/.buffer-cli
 */
function getPaths() {
  const configDir = process.env.BUFFER_CLI_CONFIG || join(homedir(), '.buffer-cli');
  const cacheDir = join(configDir, 'cache');
  return {
    CONFIG_DIR: configDir,
    AUTH_FILE: join(configDir, 'auth.json'),
    CONFIG_FILE: join(configDir, 'config.json'),
    CACHE_DIR: cacheDir,
    PROFILES_CACHE_FILE: join(cacheDir, 'profiles.json')
  };
}

/**
 * Atomically write a file with strict 0o600 permissions
 */
function writeSecureFile(targetPath: string, content: string): void {
  ensureConfigDir();
  const tmpPath = `${targetPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf-8', flag: 'wx', mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, targetPath);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

// =============================================================================
// INITIALIZATION
// =============================================================================

/**
 * Ensure config directory exists with restricted permissions
 */
export function ensureConfigDir(): void {
  const currentPaths = getPaths();
  if (!existsSync(currentPaths.CONFIG_DIR)) {
    mkdirSync(currentPaths.CONFIG_DIR, { recursive: true, mode: 0o700 });
  }
  chmodSync(currentPaths.CONFIG_DIR, 0o700);

  if (!existsSync(currentPaths.CACHE_DIR)) {
    mkdirSync(currentPaths.CACHE_DIR, { recursive: true, mode: 0o700 });
  }
  chmodSync(currentPaths.CACHE_DIR, 0o700);
}

// =============================================================================
// AUTH
// =============================================================================

/**
 * Load auth tokens from disk
 */
export function loadAuth(): AuthConfig | null {
  try {
    const { AUTH_FILE } = getPaths();
    if (!existsSync(AUTH_FILE)) {
      return null;
    }
    const data = readFileSync(AUTH_FILE, 'utf-8');
    const parsed: unknown = JSON.parse(data);
    if (!isPlainObject(parsed)) {
      return null;
    }
    return parsed as unknown as AuthConfig;
  } catch {
    return null;
  }
}

/**
 * Save auth tokens to disk atomically with 0o600 permissions
 */
export function saveAuth(auth: AuthConfig): void {
  writeSecureFile(getPaths().AUTH_FILE, JSON.stringify(auth, null, 2));
}

/**
 * Delete auth tokens (safe if file does not exist)
 */
export function deleteAuth(): void {
  rmSync(getPaths().AUTH_FILE, { force: true });
}

/**
 * Check if authenticated
 */
export function isAuthenticated(): boolean {
  const auth = loadAuth();
  if (!auth || typeof auth.access_token !== 'string' || auth.access_token.trim().length === 0) {
    return false;
  }

  // Check if token is expired (handles epoch 0 properly)
  if (typeof auth.token_expires === 'number' && auth.token_expires <= Date.now() / 1000) {
    return false;
  }

  return true;
}

// =============================================================================
// CONFIG
// =============================================================================

/**
 * Get default status config (matches wp-to-buffer-pro)
 */
export function getDefaultStatus(): StatusConfig {
  return {
    image: 2,
    message: '{title} {url}',
    schedule: 'queue_bottom',
    days: 0,
    hours: 0,
    minutes: 0,
    schedule_relative_day: '',
    schedule_relative_time: '00:00:00',
    schedule_custom_field_name: '',
    schedule_custom_field_relation: 'after',
    schedule_specific: '',
    sub_profile: '',
    update_type: '',
    text_to_image: ''
  };
}

/**
 * Get default config
 */
export function getDefaultConfig(): Config {
  return {
    proxy: false,
    log: false,
    test_mode: false,
    defaults: {
      publish: {
        enabled: true,
        status: [getDefaultStatus()]
      },
      update: {
        enabled: false,
        status: [getDefaultStatus()]
      }
    },
    profiles: {}
  };
}

/**
 * Load config from disk
 */
export function loadConfig(): Config {
  try {
    const { CONFIG_FILE } = getPaths();
    if (!existsSync(CONFIG_FILE)) {
      return getDefaultConfig();
    }
    const data = readFileSync(CONFIG_FILE, 'utf-8');
    const parsed: unknown = JSON.parse(data);
    if (!isPlainObject(parsed)) {
      return getDefaultConfig();
    }
    const config = parsed as unknown as Partial<Config>;
    const defaults = getDefaultConfig();

    // Merge with defaults to ensure all keys exist
    return {
      ...defaults,
      ...config,
      defaults: {
        ...defaults.defaults,
        ...(isPlainObject(config.defaults) ? config.defaults : {})
      },
      profiles: isPlainObject(config.profiles) ? config.profiles : {}
    };
  } catch {
    return getDefaultConfig();
  }
}

/**
 * Save config to disk
 */
export function saveConfig(config: Config): void {
  writeSecureFile(getPaths().CONFIG_FILE, JSON.stringify(config, null, 2));
}

/**
 * Update a specific config value
 */
export function updateConfig(key: string, value: unknown): void {
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error('Configuration key must be a non-empty string');
  }

  // Handle nested keys like "defaults.publish.enabled"
  const keys = key.split('.');
  for (const segment of keys) {
    if (segment.length === 0) {
      throw new Error(`Invalid configuration key "${key}": empty key segment`);
    }
    if (FORBIDDEN_KEYS.has(segment)) {
      throw new Error(`Invalid configuration key "${key}": forbidden segment "${segment}"`);
    }
  }

  const config = loadConfig();
  let current: Record<string, unknown> = config as unknown as Record<string, unknown>;

  for (let i = 0; i < keys.length - 1; i++) {
    const segment = keys[i];
    if (!isPlainObject(current[segment])) {
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }

  current[keys[keys.length - 1]] = value;
  saveConfig(config);
}

// =============================================================================
// PROFILES CACHE
// =============================================================================

/**
 * Load cached profiles
 */
export function loadProfilesCache(): ProfilesCache | null {
  try {
    const { PROFILES_CACHE_FILE } = getPaths();
    if (!existsSync(PROFILES_CACHE_FILE)) {
      return null;
    }
    const data = readFileSync(PROFILES_CACHE_FILE, 'utf-8');
    const parsed: unknown = JSON.parse(data);
    if (!isPlainObject(parsed)) {
      return null;
    }
    return parsed as unknown as ProfilesCache;
  } catch {
    return null;
  }
}

/**
 * Save profiles cache
 */
export function saveProfilesCache(cache: ProfilesCache): void {
  writeSecureFile(getPaths().PROFILES_CACHE_FILE, JSON.stringify(cache, null, 2));
}

/**
 * Check if profiles cache is stale (older than 12 hours or invalid timestamp)
 */
export function isProfilesCacheStale(): boolean {
  const cache = loadProfilesCache();
  if (!cache || typeof cache.updated_at !== 'string') {
    return true;
  }

  const updatedAtMs = Date.parse(cache.updated_at);
  if (!Number.isFinite(updatedAtMs)) {
    return true;
  }

  const cacheAge = Date.now() - updatedAtMs;
  const twelveHours = 12 * 60 * 60 * 1000;

  return cacheAge > twelveHours;
}

// =============================================================================
// EXPORTS
// =============================================================================

export const paths = {
  get CONFIG_DIR() {
    return getPaths().CONFIG_DIR;
  },
  get AUTH_FILE() {
    return getPaths().AUTH_FILE;
  },
  get CONFIG_FILE() {
    return getPaths().CONFIG_FILE;
  },
  get CACHE_DIR() {
    return getPaths().CACHE_DIR;
  },
  get PROFILES_CACHE_FILE() {
    return getPaths().PROFILES_CACHE_FILE;
  }
};
