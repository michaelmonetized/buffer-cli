import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startOAuthFlow, refreshTokenIfNeeded } from '../src/lib/oauth.js';
import { loadAuth, saveAuth, loadProfilesCache, paths } from '../src/lib/config.js';

describe('buffer-cli oauth loopback handler (100% offline)', () => {
  let tempDir: string;
  let originalConfigEnv: string | undefined;

  beforeEach(() => {
    originalConfigEnv = process.env.BUFFER_CLI_CONFIG;
    tempDir = mkdtempSync(join(tmpdir(), 'buffer-cli-oauth-test-'));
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

  it('binds loopback with nonce path, ignores non-settling 404/405, and saves auth atomically with 0o600', async () => {
    let wrongPathStatus = 0;
    let postStatus = 0;
    let postAllow = '';
    let successStatus = 0;
    let cacheControl = '';
    let referrerPolicy = '';
    let clientDone!: Promise<void>;

    const auth = await startOAuthFlow({
      port: 0,
      host: '127.0.0.1',
      timeoutMs: 5000,
      fetchProfiles: async () => [
        {
          id: 'p1',
          social_network_id: 's1',
          formatted_service: 'LinkedIn',
          formatted_username: '@demo',
          service: 'linkedin',
          timezone: 'UTC',
          can_be_subprofile: false
        }
      ],
      openUrl: async (authUrl) => {
        clientDone = (async () => {
          const callbackUrl = new URL(authUrl).searchParams.get('state');
          expect(callbackUrl).toBeTruthy();
          const cb = new URL(callbackUrl!);
          expect(cb.hostname).toBe('127.0.0.1');
          expect(cb.pathname).toMatch(/^\/callback\/[0-9a-f]{32}$/);

          // Wrong nonce path returns non-settling 404
          const wrongRes = await fetch(`${cb.origin}/callback/wrong-nonce`);
          wrongPathStatus = wrongRes.status;

          // Non-GET method returns non-settling 405
          const postRes = await fetch(callbackUrl!, { method: 'POST' });
          postStatus = postRes.status;
          postAllow = postRes.headers.get('allow') || '';

          // Valid GET callback completes OAuth
          const okRes = await fetch(
            `${callbackUrl}?access_token=offline-tok-1&refresh_token=offline-ref-1&expires_in=7200`
          );
          successStatus = okRes.status;
          cacheControl = okRes.headers.get('cache-control') || '';
          referrerPolicy = okRes.headers.get('referrer-policy') || '';
        })();
        await clientDone;
      }
    });
    await clientDone;

    expect(wrongPathStatus).toBe(404);
    expect(postStatus).toBe(405);
    expect(postAllow).toBe('GET');
    expect(successStatus).toBe(200);
    expect(cacheControl).toBe('no-store');
    expect(referrerPolicy).toBe('no-referrer');
    expect(auth.access_token).toBe('offline-tok-1');
    expect(auth.refresh_token).toBe('offline-ref-1');
    expect(typeof auth.token_expires).toBe('number');
    expect(loadAuth()?.access_token).toBe('offline-tok-1');
    expect(statSync(paths.AUTH_FILE).mode & 0o777).toBe(0o600);
    expect(loadProfilesCache()?.profiles['p1']?.service).toBe('linkedin');
  });

  it('escapes HTML in OAuth error query parameter to prevent reflected XSS', async () => {
    let errorHtml = '';
    let errorStatus = 0;
    let contentType = '';
    let clientDone!: Promise<void>;

    await expect(
      startOAuthFlow({
        port: 0,
        host: '127.0.0.1',
        timeoutMs: 5000,
        openUrl: async (authUrl) => {
          clientDone = (async () => {
            const callbackUrl = new URL(authUrl).searchParams.get('state')!;
            const xssPayload = encodeURIComponent('<script>alert("xss")</script>');
            const res = await fetch(`${callbackUrl}?error=${xssPayload}`);
            errorStatus = res.status;
            contentType = res.headers.get('content-type') || '';
            errorHtml = await res.text();
          })();
          await clientDone;
        }
      })
    ).rejects.toThrow('OAuth error:');
    await clientDone;

    expect(errorStatus).toBe(400);
    expect(contentType).toContain('text/html');
    expect(errorHtml).not.toContain('<script>alert');
    expect(errorHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  });

  it('rejects missing/whitespace access_token and invalid expires_in values', async () => {
    await expect(
      startOAuthFlow({
        port: 0,
        host: '127.0.0.1',
        timeoutMs: 5000,
        openUrl: async (authUrl) => {
          const callbackUrl = new URL(authUrl).searchParams.get('state')!;
          await fetch(`${callbackUrl}?access_token=%20%20`);
        }
      })
    ).rejects.toThrow('No access token received');

    await expect(
      startOAuthFlow({
        port: 0,
        host: '127.0.0.1',
        timeoutMs: 5000,
        openUrl: async (authUrl) => {
          const callbackUrl = new URL(authUrl).searchParams.get('state')!;
          await fetch(`${callbackUrl}?access_token=valid-tok&expires_in=123abc`);
        }
      })
    ).rejects.toThrow('Invalid expires_in value');
  });

  it('returns 409 on concurrent overlapping callbacks while fetchProfiles is in flight', async () => {
    let concurrentStatus = 0;
    let releaseProfiles!: () => void;
    const profilesGate = new Promise<void>(resolve => {
      releaseProfiles = resolve;
    });

    const auth = await startOAuthFlow({
      port: 0,
      host: '127.0.0.1',
      timeoutMs: 5000,
      fetchProfiles: async () => {
        await profilesGate;
        return [];
      },
      openUrl: async (authUrl) => {
        const callbackUrl = new URL(authUrl).searchParams.get('state')!;
        const firstPromise = fetch(`${callbackUrl}?access_token=tok-primary`);
        // Give first request a tick to enter fetchProfiles
        await new Promise(r => setTimeout(r, 25));
        const secondRes = await fetch(`${callbackUrl}?access_token=tok-second`);
        concurrentStatus = secondRes.status;
        releaseProfiles();
        await firstPromise;
      }
    });

    expect(concurrentStatus).toBe(409);
    expect(auth.access_token).toBe('tok-primary');
  });

  it('cleans up server cleanly on timeout', async () => {
    await expect(
      startOAuthFlow({
        port: 0,
        host: '127.0.0.1',
        timeoutMs: 60,
        openUrl: async () => {
          // Never send callback
        }
      })
    ).rejects.toThrow('Authentication timed out');
  });

  it('evaluates refreshTokenIfNeeded across missing, epoch-0, expiring, valid, and non-expiring tokens', async () => {
    expect(await refreshTokenIfNeeded()).toBe(false);

    saveAuth({ access_token: 'tok', refresh_token: '', token_expires: 0 });
    expect(await refreshTokenIfNeeded()).toBe(false);

    saveAuth({
      access_token: 'tok',
      refresh_token: '',
      token_expires: Math.floor(Date.now() / 1000) + 1800
    });
    expect(await refreshTokenIfNeeded()).toBe(false);

    saveAuth({
      access_token: 'tok',
      refresh_token: '',
      token_expires: Math.floor(Date.now() / 1000) + 7200
    });
    expect(await refreshTokenIfNeeded()).toBe(true);

    saveAuth({ access_token: 'tok', refresh_token: '', token_expires: false });
    expect(await refreshTokenIfNeeded()).toBe(true);
  });
});
