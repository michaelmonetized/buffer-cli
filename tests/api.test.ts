import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { BufferApi } from '../src/lib/api.js';
import type { AuthConfig } from '../src/lib/types.js';

describe('buffer-cli api client (offline mocked fetch)', () => {
  const originalFetch = globalThis.fetch;
  let originalHostEnv: string | undefined;

  const sampleAuth: AuthConfig = {
    access_token: 'fake+token&secret=1',
    refresh_token: 'fake-refresh-secret',
    token_expires: false
  };

  beforeEach(() => {
    originalHostEnv = process.env.BUFFER_CLI_HOST;
    delete process.env.BUFFER_CLI_HOST;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalHostEnv === undefined) {
      delete process.env.BUFFER_CLI_HOST;
    } else {
      process.env.BUFFER_CLI_HOST = originalHostEnv;
    }
  });

  it('builds OAuth authorization URL with encoded callback state', () => {
    const url = BufferApi.getOAuthUrl('http://127.0.0.1:9876/callback/abc123');
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://bufferapp.com');
    expect(parsed.pathname).toBe('/oauth2/authorize');
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('state')).toBe('http://127.0.0.1:9876/callback/abc123');
  });

  it('URL-encodes access_token and omits X-Forwarded-Host on direct requests unless configured', async () => {
    let capturedUrl = '';
    let capturedHeaders: Record<string, string> = {};

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(
        JSON.stringify({
          id: 'u1',
          name: 'Test User',
          email: 'user@example.com',
          timezone: 'UTC',
          plan: 'free'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const api = new BufferApi(sampleAuth, false);
    const user = await api.getUser();
    expect(user.id).toBe('u1');
    expect(capturedUrl).toContain(
      `access_token=${encodeURIComponent(sampleAuth.access_token)}`
    );
    expect(capturedHeaders['X-Forwarded-Host']).toBeUndefined();
  });

  it('validates BUFFER_CLI_HOST against header injection and attaches valid custom host', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ id: 'u1' }), { status: 200 })) as typeof fetch;

    process.env.BUFFER_CLI_HOST = 'bad.host\r\nX-Injected: yes';
    const api = new BufferApi(sampleAuth, false);
    await expect(api.getUser()).rejects.toThrow('Invalid BUFFER_CLI_HOST');

    let capturedHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      return new Response(JSON.stringify({ id: 'u1' }), { status: 200 });
    }) as typeof fetch;

    process.env.BUFFER_CLI_HOST = 'social.example.com';
    await api.getUser();
    expect(capturedHeaders['X-Forwarded-Host']).toBe('social.example.com');
  });

  it('transforms profiles with subprofiles and encodes profile/update IDs safely', async () => {
    const requestedUrls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const urlStr = String(input);
      requestedUrls.push(urlStr);

      if (urlStr.includes('/profiles.json')) {
        return new Response(
          JSON.stringify([
            {
              id: 'prof-1',
              service_id: 'svc-1',
              formatted_service: 'Pinterest',
              formatted_username: '@demo',
              service: 'pinterest',
              timezone: 'America/New_York',
              subprofiles: [{ id: 'board-1', name: 'Ideas', service: 'pinterest' }]
            }
          ]),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ updates: [], id: 'upd-1' }), { status: 200 });
    }) as typeof fetch;

    const api = new BufferApi(sampleAuth);
    const profiles = await api.getProfiles();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].subprofiles?.['board-1']?.name).toBe('Ideas');

    await api.getPendingUpdates('../evil?x=1');
    await api.getUpdate('upd/123#frag');
    expect(requestedUrls[1]).toContain('/profiles/..%2Fevil%3Fx%3D1/updates/pending.json');
    expect(requestedUrls[2]).toContain('/updates/upd%2F123%23frag.json');

    await expect(api.getPendingUpdates('   ')).rejects.toThrow('Profile ID is required');
    await expect(api.getUpdate('')).rejects.toThrow('Update ID is required');
  });

  it('serializes createUpdate form parameters including media, scheduling, draft, and subprofiles', async () => {
    let capturedBody = '';
    let capturedMethod = '';

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedMethod = init?.method ?? '';
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          success: true,
          message: 'Queued',
          updates: [{ id: 'u-1', profile_id: 'p-1', text: 'Hello', created_at: 1, due_at: 2, status: 'pending' }]
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const api = new BufferApi(sampleAuth);
    const res = await api.createUpdate({
      profile_ids: ['p-1', 'p-2'],
      text: 'Hello world',
      media: { link: 'https://example.com', picture: 'https://example.com/a.png' },
      scheduled_at: 1767225600,
      is_draft: true,
      shorten: false,
      subprofile_ids: ['board-1']
    });

    expect(res.success).toBe(true);
    expect(capturedMethod).toBe('POST');
    const bodyParams = new URLSearchParams(capturedBody);
    expect(bodyParams.get('text')).toBe('Hello world');
    expect(bodyParams.get('profile_ids[0]')).toBe('p-1');
    expect(bodyParams.get('profile_ids[1]')).toBe('p-2');
    expect(bodyParams.get('media[link]')).toBe('https://example.com');
    expect(bodyParams.get('media[picture]')).toBe('https://example.com/a.png');
    expect(bodyParams.get('scheduled_at')).toBe('1767225600');
    expect(bodyParams.get('is_draft')).toBe('true');
    expect(bodyParams.get('shorten')).toBe('false');
    expect(bodyParams.get('subprofile_ids[0]')).toBe('board-1');
  });

  it('handles non-JSON 502 responses, API error hints, and redacts tokens in direct and proxy errors', async () => {
    // Non-JSON HTML gateway error
    globalThis.fetch = (async () =>
      new Response('<html>502 Bad Gateway</html>', { status: 502 })) as typeof fetch;
    const api = new BufferApi(sampleAuth);
    await expect(api.getUser()).rejects.toThrow('Buffer API Error #502: Invalid JSON response');

    // Structured Buffer API error with hint
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ code: 1025, message: 'Duplicate update' }), {
        status: 400
      })) as typeof fetch;
    await expect(api.getUser()).rejects.toThrow('Duplicate post detected');

    // Direct network error leaking token in URL must be redacted
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      throw new Error(`connect failed for ${String(input)}`);
    }) as typeof fetch;
    try {
      await api.getUser();
      throw new Error('Expected failure');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(sampleAuth.access_token);
      expect(msg).not.toContain(encodeURIComponent(sampleAuth.access_token));
      expect(msg).toContain('[REDACTED]');
    }

    // Proxy-mode network error leaking double-encoded access_token%3D must be redacted
    const proxyApi = new BufferApi(sampleAuth, true);
    try {
      await proxyApi.getUser();
      throw new Error('Expected failure');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).not.toContain(sampleAuth.access_token);
      expect(msg).not.toContain(encodeURIComponent(sampleAuth.access_token));
      expect(msg).toContain('[REDACTED]');
    }
  });
});
