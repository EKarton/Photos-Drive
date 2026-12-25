import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { z } from 'zod';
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

/** Short-lived access token returned by POST /auth/v1/cli/token. */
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

/** How long the loopback listener stays open waiting for sign-in. */
export const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Starts a stateless PKCE loopback login (RFC 8252 + RFC 7636):
 * 1. Binds strictly to http://127.0.0.1:<ephemeral port>/callback.
 * 2. Returns the authorize URL pointing at the Web API's /auth/v1/cli/authorize.
 * 3. Exchanges the returned 60s code + PKCE verifier at POST /auth/v1/cli/token.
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
      sendPage(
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
      sendPage(res, 400, 'Sign-in failed', message);
      finish(new Error(message));
      return;
    }

    try {
      const tokenRes = await fetchFn(`${options.apiUrl}/auth/v1/cli/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri
        })
      });

      if (!tokenRes.ok) {
        throw new Error(`Token exchange failed (HTTP ${tokenRes.status})`);
      }

      const tokens = tokenResponseSchema.parse(await tokenRes.json());
      sendPage(
        res,
        200,
        'Signed in to Photos Drive',
        'You can close this tab and return to your AI agent.'
      );
      finish(undefined, tokens);
    } catch (err) {
      const message = `Sign-in failed: ${(err as Error).message}`;
      sendPage(res, 500, 'Sign-in failed', message);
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

  const authorizeUrl = new URL(`${options.apiUrl}/auth/v1/cli/authorize`);
  authorizeUrl.search = new URLSearchParams({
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

function sendPage(
  res: http.ServerResponse,
  status: number,
  title: string,
  message: string
) {
  const escapeHtml = (value: string) =>
    value.replace(
      /[&<>"']/g,
      (char) =>
        ({
          '&': '&amp;',
          '<': '&lt;',
          '>': '&gt;',
          '"': '&quot;',
          "'": '&#39;'
        })[char]!
    );

  res
    .writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
    })
    .end(
      `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
        `<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}main{max-width:32rem;text-align:center;padding:1.5rem}</style>` +
        `</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`
    );
}
