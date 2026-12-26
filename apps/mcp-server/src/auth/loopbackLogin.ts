import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
import { sendCallbackPage } from './callbackPage.js';
import {
  computeCodeChallenge,
  generateCodeVerifier,
  generateState,
  safeEqual
} from './pkce.js';

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.literal('Bearer'),
  expires_in: z.number().positive()
});

/** Static OAuth 2.1 public client ID for local stdio MCP / CLI loopback login. */
export const CLI_OAUTH_CLIENT_ID = 'photos-drive-cli';

/** Short-lived access token returned by POST /auth/v1/oauth/token. */
export type CliTokenResponse = z.infer<typeof tokenResponseSchema>;

/** A sign-in waiting for the user to complete Google Sign-In in their browser. */
export interface PendingLogin {
  /** The URL the user should open to sign in. */
  readonly authorizeUrl: string;

  /** Resolves with the short-lived access token once sign-in succeeds. */
  readonly completion: Promise<CliTokenResponse>;

  /** Stops the loopback listener and cancels waiting. */
  cancel(): void;
}

export interface LoopbackLoginOptions {
  readonly apiUrl: string;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

/** Function that initiates a PKCE loopback login flow. */
export type LoopbackLoginStarter = (
  options: LoopbackLoginOptions
) => Promise<PendingLogin>;

/** How long the loopback listener stays open waiting for sign-in. */
export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Starts a stateless PKCE loopback login (RFC 8252 + RFC 7636):
 * 1. Binds strictly to http://127.0.0.1:<ephemeral port>/callback.
 * 2. Returns the authorize URL pointing at the Web API's /auth/v1/oauth/authorize.
 * 3. Exchanges the returned 60s code + PKCE verifier at POST /auth/v1/oauth/token.
 */
export async function startLoopbackLogin(
  options: LoopbackLoginOptions
): Promise<PendingLogin> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const fetchFn = options.fetchFn ?? fetch;
  const codeVerifier = generateCodeVerifier();
  const state = generateState();

  let resolveCompletion!: (tokens: CliTokenResponse) => void;
  let rejectCompletion!: (error: Error) => void;
  const completion = new Promise<CliTokenResponse>((resolve, reject) => {
    resolveCompletion = resolve;
    rejectCompletion = reject;
  });
  // Prevent unhandled rejection warnings if the caller cancels or ignores it.
  completion.catch(() => {});

  let redirectUri = '';
  let isDone = false;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/callback' || isDone) {
      res.writeHead(404).end();
      return;
    }

    const returnedState = url.searchParams.get('state') ?? '';
    if (!safeEqual(returnedState, state)) {
      sendCallbackPage(
        res,
        400,
        'Sign-in failed',
        'This sign-in link is invalid or does not match the active request.'
      );
      return;
    }

    isDone = true;
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');

    if (error || !code) {
      const message =
        error === 'access_denied'
          ? 'Access was denied. Make sure you sign in with an account allowed to access this Photos Drive.'
          : `Sign-in failed (${error ?? 'missing code'}).`;
      sendCallbackPage(res, 400, 'Sign-in failed', message);
      finish(new Error(message));
      return;
    }

    try {
      const tokenRes = await fetchFn(`${options.apiUrl}/auth/v1/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: CLI_OAUTH_CLIENT_ID,
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri
        })
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed (HTTP ${tokenRes.status})`);
      }

      const tokens = tokenResponseSchema.parse(await tokenRes.json());
      sendCallbackPage(
        res,
        200,
        'Signed in to Photos Drive',
        'You can close this tab and return to your AI agent.'
      );
      finish(undefined, tokens);
    } catch (err) {
      const message = `Sign-in failed: ${(err as Error).message}`;
      sendCallbackPage(res, 500, 'Sign-in failed', message);
      finish(new Error(message));
    }
  });

  const timer = setTimeout(() => {
    isDone = true;
    finish(new Error('Timed out waiting for browser sign-in.'));
  }, timeoutMs);
  timer.unref();

  function finish(error?: Error, tokens?: CliTokenResponse) {
    clearTimeout(timer);
    server.close();
    if (error) {
      rejectCompletion(error);
    } else {
      resolveCompletion(tokens!);
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  server.unref();

  const { port } = server.address() as AddressInfo;
  redirectUri = `http://127.0.0.1:${port}/callback`;

  const authorizeUrl = new URL(`${options.apiUrl}/auth/v1/oauth/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: CLI_OAUTH_CLIENT_ID,
    redirect_uri: redirectUri,
    state,
    code_challenge: computeCodeChallenge(codeVerifier),
    code_challenge_method: 'S256'
  }).toString();

  return {
    authorizeUrl: authorizeUrl.toString(),
    completion,
    cancel: () => {
      if (!isDone) {
        isDone = true;
        finish(new Error('Sign-in was cancelled.'));
      }
    }
  };
}
