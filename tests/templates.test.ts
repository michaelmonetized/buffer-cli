import { describe, it, expect } from 'bun:test';
import {
  processTemplate,
  extractTags,
  validateTemplate,
  getAvailableTags
} from '../src/lib/templates.js';

describe('buffer-cli templates', () => {
  it('substitutes built-in tags, explicit date/time, and custom context fields', () => {
    const output = processTemplate(
      '{title} by {author} on {date} at {time} ({customTag}) -> {url}',
      {
        title: 'Launch Day',
        author: 'Alex',
        date: '2026-07-04',
        time: '09:30',
        customTag: 'featured',
        url: 'https://example.com/post'
      }
    );

    expect(output).toBe('Launch Day by Alex on 2026-07-04 at 09:30 (featured) -> https://example.com/post');
  });

  it('truncates excerpt from content when excerpt is not supplied', () => {
    const longContent = 'A'.repeat(120);
    const out = processTemplate('{excerpt}', { content: longContent });
    expect(out.length).toBe(100);
    expect(out.endsWith('…')).toBe(true);
  });

  it('auto-generates hashtags from title/content and respects explicit hashtags', () => {
    const auto = processTemplate('{hashtags}', {
      title: 'Building Reliable Command Line Automation Tools'
    });
    expect(auto).toBe('#automation #building #reliable');

    const explicit = processTemplate('{hashtags}', {
      title: 'Ignored',
      hashtags: '#custom #tags'
    });
    expect(explicit).toBe('#custom #tags');
  });

  it('does not resolve Object.prototype properties as template tags', () => {
    const out = processTemplate('{toString} {constructor} {__proto__} {valueOf}', {
      title: 'Safe'
    });
    expect(out).toBe('{toString} {constructor} {__proto__} {valueOf}');
  });

  it('extracts unique lowercased tags across repeated calls without regex state leakage', () => {
    const first = extractTags('{title} {TITLE} {url} {unknown}');
    const second = extractTags('{author} {hashtags}');
    expect(first).toEqual(['title', 'url', 'unknown']);
    expect(second).toEqual(['author', 'hashtags']);
  });

  it('validates known and unknown tags cleanly (including prototype property names)', () => {
    expect(validateTemplate('{title} {url} {hashtags}')).toEqual({
      valid: true,
      unknownTags: []
    });

    expect(validateTemplate('{title} {toString} {custom_field}')).toEqual({
      valid: false,
      unknownTags: ['tostring', 'custom_field']
    });
  });

  it('returns documented available tags', () => {
    const tags = getAvailableTags();
    expect(tags['{title}']).toBeDefined();
    expect(tags['{url}']).toBeDefined();
    expect(tags['{hashtags}']).toBeDefined();
  });
});
