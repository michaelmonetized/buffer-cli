/**
 * OAuth Flow Handler
 *
 * Handles browser-based OAuth authentication with Buffer
 */

import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { URL } from 'node:url';
import { BufferApi } from './api.js';
import { saveAuth, loadAuth, saveProfilesCache } from './config.js';
import type { AuthConfig, Profile, ProfilesCache } from './types.js';

// =============================================================================
// CONSTANTS & TYPES
// =============================================================================

const CALLBACK_PORT = 9876;
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PATH = '/callback';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

export interface OAuthFlowOptions {
  port?: number;
  host?: string;
  timeoutMs?: number;
  openUrl?: (url: string) => Promise<void>;
  fetchProfiles?: (auth: AuthConfig) => Promise<Profile[]>;
}

const HTML_SECURITY_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  Connection: 'close'
};

const TEXT_SECURITY_HEADERS: Record<string, string> = {
  'Content-Type': 'text/plain; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  Connection: 'close'
};

/**
 * Escape HTML special characters to prevent reflected XSS
 */
function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// =============================================================================
// OAUTH HANDLER
// =============================================================================

/**
 * Start OAuth flow
 *
 * 1. Starts local loopback HTTP server for callback with per-flow nonce path
 * 2. Opens browser to Buffer auth URL
 * 3. Waits for callback with tokens
 * 4. Stores tokens and fetches profiles
 */
export async function startOAuthFlow(options: OAuthFlowOptions = {}): Promise<AuthConfig> {
  const host = options.host ?? CALLBACK_HOST;
  const requestedPort = options.port ?? CALLBACK_PORT;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const nonce = randomBytes(16).toString('hex');
  const expectedPath = `${CALLBACK_PATH}/${nonce}`;

  return new Promise((resolve, reject) => {
    let server: Server;
    let actualPort = requestedPort;
    let settled = false;
    let handling = false;

    const cleanup = (forceCloseConnections = false) => {
      clearTimeout(timeoutHandle);
      try {
        server.close();
        if (forceCloseConnections && typeof server.closeAllConnections === 'function') {
          server.closeAllConnections();
        } else if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      } catch {
        // Ignore teardown errors
      }
    };

    const settleResolve = (value: AuthConfig) => {
      if (settled) return;
      settled = true;
      cleanup(false);
      resolve(value);
    };

    const settleReject = (err: Error, forceCloseConnections = false) => {
      if (settled) return;
      settled = true;
      cleanup(forceCloseConnections);
      reject(err);
    };

    const handleCallback = async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url || '/', `http://${host}:${actualPort}`);

      if (url.pathname !== expectedPath) {
        res.writeHead(404, TEXT_SECURITY_HEADERS);
        res.end('Not found');
        return;
      }

      if ((req.method || 'GET').toUpperCase() !== 'GET') {
        res.writeHead(405, { ...TEXT_SECURITY_HEADERS, Allow: 'GET' });
        res.end('Method not allowed');
        return;
      }

      if (handling || settled) {
        res.writeHead(409, TEXT_SECURITY_HEADERS);
        res.end('Callback already in progress');
        return;
      }

      // Acquire lock synchronously before any async work
      handling = true;

      const accessToken = url.searchParams.get('access_token');
      const refreshToken = url.searchParams.get('refresh_token');
      const expiresIn = url.searchParams.get('expires_in');
      const error = url.searchParams.get('error');

      if (error) {
        res.writeHead(400, HTML_SECURITY_HEADERS);
        res.end(`
          <!DOCTYPE html>
          <html>
          <head><title>Authentication Failed</title></head>
          <body style="font-family: system-ui; text-align: center; padding: 50px;">
            <h1>Authentication Failed</h1>
            <p>Error: ${escapeHtml(error)}</p>
            <p>Please try again.</p>
          </body>
          </html>
        `, () => settleReject(new Error(`OAuth error: ${error}`)));
        return;
      }

      if (!accessToken || accessToken.trim().length === 0) {
        res.writeHead(400, HTML_SECURITY_HEADERS);
        res.end(`
          <!DOCTYPE html>
          <html>
          <head><title>Authentication Failed</title></head>
          <body style="font-family: system-ui; text-align: center; padding: 50px;">
            <h1>Authentication Failed</h1>
            <p>No access token received.</p>
            <p>Please try again.</p>
          </body>
          </html>
        `, () => settleReject(new Error('No access token received')));
        return;
      }

      let tokenExpires: number | false = false;
      if (expiresIn !== null && expiresIn !== '') {
        if (!/^\d+$/.test(expiresIn)) {
          res.writeHead(400, HTML_SECURITY_HEADERS);
          res.end(`
            <!DOCTYPE html>
            <html>
            <head><title>Authentication Failed</title></head>
            <body style="font-family: system-ui; text-align: center; padding: 50px;">
              <h1>Authentication Failed</h1>
              <p>Invalid expires_in value.</p>
              <p>Please try again.</p>
            </body>
            </html>
          `, () => settleReject(new Error('Invalid expires_in value')));
          return;
        }
        const seconds = Number(expiresIn);
        if (!Number.isSafeInteger(seconds) || seconds <= 0) {
          res.writeHead(400, HTML_SECURITY_HEADERS);
          res.end(`
            <!DOCTYPE html>
            <html>
            <head><title>Authentication Failed</title></head>
            <body style="font-family: system-ui; text-align: center; padding: 50px;">
              <h1>Authentication Failed</h1>
              <p>Invalid expires_in value.</p>
              <p>Please try again.</p>
            </body>
            </html>
          `, () => settleReject(new Error('Invalid expires_in value')));
          return;
        }
        tokenExpires = Math.floor(Date.now() / 1000) + seconds;
      }

      // Build auth config
      const auth: AuthConfig = {
        access_token: accessToken.trim(),
        refresh_token: (refreshToken || '').trim(),
        token_expires: tokenExpires
      };

      // Save auth atomically with 0o600 permissions
      saveAuth(auth);

      // Fetch and cache profiles (non-fatal)
      try {
        const profiles = options.fetchProfiles
          ? await options.fetchProfiles(auth)
          : await new BufferApi(auth).getProfiles();

        const cache: ProfilesCache = {
          updated_at: new Date().toISOString(),
          profiles: Object.fromEntries(profiles.map(p => [p.id, p]))
        };
        saveProfilesCache(cache);
      } catch (e) {
        // Non-fatal - profiles can be synced later
        console.warn('Warning: Could not fetch profiles:', e);
      }

      // Send success response and settle after flushing
      res.writeHead(200, HTML_SECURITY_HEADERS);
      res.end(`
        <!DOCTYPE html>
        <html>
        <head><title>Authentication Successful</title></head>
        <body style="font-family: system-ui; text-align: center; padding: 50px;">
          <h1>Authentication Successful!</h1>
          <p>You can close this window and return to your terminal.</p>
          <script>setTimeout(() => window.close(), 3000);</script>
        </body>
        </html>
      `, () => settleResolve(auth));
    };

    const timeoutHandle = setTimeout(() => {
      settleReject(new Error('Authentication timed out. Please try again.'), true);
    }, timeoutMs);

    // Create server bound strictly to loopback
    server = createServer(handleCallback);

    server.on('error', (err) => {
      settleReject(new Error(`Failed to start callback server: ${err.message}`));
    });

    server.listen(requestedPort, host, async () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        actualPort = (addr as AddressInfo).port;
      }

      const callbackUrl = `http://${host}:${actualPort}${expectedPath}`;
      const authUrl = BufferApi.getOAuthUrl(callbackUrl);

      if (!options.openUrl) {
        console.log('\n🔐 Opening browser for Buffer authentication...\n');
        console.log(`If browser doesn't open, visit:\n${authUrl}\n`);
      }

      // Open browser (or invoke test hook)
      try {
        if (options.openUrl) {
          await options.openUrl(authUrl);
        } else {
          const { default: open } = await import('open');
          await open(authUrl);
        }
      } catch {
        // Browser open failed - user will need to copy URL
      }
    });
  });
}

/**
 * Check if token needs refresh and refresh if needed
 */
export async function refreshTokenIfNeeded(): Promise<boolean> {
  const auth = loadAuth();
  if (!auth || typeof auth.access_token !== 'string' || auth.access_token.trim().length === 0) {
    return false;
  }

  // Check if token is expired or will expire soon (within 1 hour)
  if (typeof auth.token_expires === 'number' && auth.token_expires < Date.now() / 1000 + 3600) {
    // TODO: Implement token refresh via WPZinc gateway
    // For now, just return false to trigger re-auth
    return false;
  }

  return true;
}
