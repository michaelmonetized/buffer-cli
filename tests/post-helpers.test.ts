import { describe, it, expect } from 'bun:test';
import {
  findProfile,
  parseScheduleTime,
  validateHttpUrl,
  validateScheduleOptions,
  parseConfigValue
} from '../src/lib/post-helpers.js';
import type { Profile } from '../src/lib/types.js';

const sampleProfiles: Record<string, Profile> = {
  p1: {
    id: 'p1',
    social_network_id: 'sn1',
    formatted_service: 'LinkedIn',
    formatted_username: 'twitter-fan-account',
    service: 'linkedin',
    timezone: 'UTC',
    can_be_subprofile: false
  },
  p2: {
    id: 'p2',
    social_network_id: 'sn2',
    formatted_service: 'Twitter',
    formatted_username: '@official',
    service: 'twitter',
    timezone: 'UTC',
    can_be_subprofile: false
  }
};

describe('buffer-cli post & config helpers', () => {
  it('finds profiles with exact precedence (id -> service -> formatted_service -> username) and rejects empty query', () => {
    expect(findProfile(sampleProfiles, '')).toBeNull();
    expect(findProfile(sampleProfiles, '   ')).toBeNull();
    expect(findProfile(sampleProfiles, 'p2')?.id).toBe('p2');
    // Even though p1 username contains "twitter", exact service match selects p2
    expect(findProfile(sampleProfiles, 'twitter')?.id).toBe('p2');
    expect(findProfile(sampleProfiles, 'LinkedIn')?.id).toBe('p1');
    expect(findProfile(sampleProfiles, 'fan-account')?.id).toBe('p1');
    expect(findProfile(sampleProfiles, 'nonexistent')).toBeNull();
  });

  it('parses UTC ISO and space-separated schedule times and rejects invalid values', () => {
    const iso = parseScheduleTime('2026-12-25T15:30:00Z');
    expect(iso?.getTime()).toBe(Date.UTC(2026, 11, 25, 15, 30, 0));

    const spaced = parseScheduleTime('2026-12-25 15:30:00Z');
    expect(spaced?.getTime()).toBe(Date.UTC(2026, 11, 25, 15, 30, 0));

    expect(parseScheduleTime('')).toBeNull();
    expect(parseScheduleTime('not-a-date')).toBeNull();
  });

  it('allows only http and https URLs', () => {
    expect(validateHttpUrl('https://example.com/img.png', 'image URL')).toBe(
      'https://example.com/img.png'
    );
    expect(validateHttpUrl('http://example.com/post', 'link URL')).toBe(
      'http://example.com/post'
    );
    expect(() => validateHttpUrl('javascript:alert(1)', 'link URL')).toThrow(
      'only http:// and https:// URLs are allowed'
    );
    expect(() => validateHttpUrl('file:///etc/passwd', 'image URL')).toThrow(
      'only http:// and https:// URLs are allowed'
    );
    expect(() => validateHttpUrl('not a url', 'link URL')).toThrow('must be a valid http(s) URL');
  });

  it('rejects all pairwise conflicts among --now, --queue, and --schedule', () => {
    expect(() => validateScheduleOptions({})).not.toThrow();
    expect(() => validateScheduleOptions({ now: true })).not.toThrow();
    expect(() => validateScheduleOptions({ queue: true })).not.toThrow();
    expect(() => validateScheduleOptions({ schedule: '2026-12-25T10:00:00Z' })).not.toThrow();

    expect(() => validateScheduleOptions({ now: true, queue: true })).toThrow('Conflicting');
    expect(() =>
      validateScheduleOptions({ now: true, schedule: '2026-12-25T10:00:00Z' })
    ).toThrow('Conflicting');
    expect(() =>
      validateScheduleOptions({ queue: true, schedule: '2026-12-25T10:00:00Z' })
    ).toThrow('Conflicting');
  });

  it('parses CLI config values without coercing empty strings or Infinity to numbers', () => {
    expect(parseConfigValue('true')).toBe(true);
    expect(parseConfigValue('false')).toBe(false);
    expect(parseConfigValue('42')).toBe(42);
    expect(parseConfigValue('0')).toBe(0);
    expect(parseConfigValue('')).toBe('');
    expect(parseConfigValue('   ')).toBe('   ');
    expect(parseConfigValue('Infinity')).toBe('Infinity');
    expect(parseConfigValue('-Infinity')).toBe('-Infinity');
    expect(parseConfigValue('NaN')).toBe('NaN');
    expect(parseConfigValue('hello')).toBe('hello');
  });
});
