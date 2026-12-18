/**
 * Pure CLI helper utilities for post & config commands
 */

import type { PostOptions, Profile } from './types.js';

/**
 * Find a profile by ID, service name, formatted service, or username substring
 * Uses explicit precedence passes so exact matches are never shadowed by substrings.
 */
export function findProfile(profiles: Record<string, Profile>, query: string): Profile | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const list = Object.values(profiles);
  const q = trimmed.toLowerCase();

  // Pass 1: exact ID
  for (const profile of list) {
    if (profile.id === trimmed) {
      return profile;
    }
  }

  // Pass 2: exact service name
  for (const profile of list) {
    if (profile.service.toLowerCase() === q) {
      return profile;
    }
  }

  // Pass 3: exact formatted service name
  for (const profile of list) {
    if (profile.formatted_service.toLowerCase() === q) {
      return profile;
    }
  }

  // Pass 4: substring match on formatted username
  for (const profile of list) {
    if (profile.formatted_username?.toLowerCase().includes(q)) {
      return profile;
    }
  }

  return null;
}

/**
 * Parse a schedule time string
 */
export function parseScheduleTime(input: string): Date | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return null;
  }

  // Try parsing as-is
  let date = new Date(trimmed);
  if (!Number.isNaN(date.getTime())) {
    return date;
  }

  // Try with T separator
  date = new Date(trimmed.replace(' ', 'T'));
  if (!Number.isNaN(date.getTime())) {
    return date;
  }

  return null;
}

/**
 * Validate that a URL uses http: or https: scheme
 */
export function validateHttpUrl(input: string, label: string): string {
  const trimmed = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label}: "${input}" must be a valid http(s) URL`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${label}: only http:// and https:// URLs are allowed`);
  }

  return parsed.toString();
}

/**
 * Reject mutually exclusive scheduling options
 */
export function validateScheduleOptions(
  options: Pick<PostOptions, 'now' | 'queue' | 'schedule'>
): void {
  const active: string[] = [];
  if (options.now) active.push('--now');
  if (options.queue) active.push('--queue');
  if (options.schedule) active.push('--schedule');

  if (active.length > 1) {
    throw new Error(`Conflicting scheduling options: ${active.join(' and ')} cannot be combined`);
  }
}

/**
 * Parse a CLI config value into boolean, finite number, or string
 */
export function parseConfigValue(value: string): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.trim() !== '') {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) {
      return asNumber;
    }
  }
  return value;
}
