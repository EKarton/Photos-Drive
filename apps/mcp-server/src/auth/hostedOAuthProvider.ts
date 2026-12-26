import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
  ServerError,
  UnsupportedGrantTypeError
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type {
  AuthorizationParams,
  OAuthServerProvider
} from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokens
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Request, Response } from 'express';
import { importSPKI, jwtVerify, type CryptoKey } from 'jose';
import { z } from 'zod';
import type { Clock } from './clock.js';
import {
  computeCodeChallenge,
  generateCodeVerifier,
  generateState
} from './pkce.js';

const ACCESS_TOKEN_ISSUER = 'Photos-Drive';
const MCP_ACCESS_TOKEN_AUDIENCE = 'Photos-Drive-Mcp';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
const MAX_REGISTERED_CLIENTS = 500;
const MAX_PENDING_AUTHS = 1_000;
const MAX_AUTH_CODES = 1_000;
const DEFAULT_CLIENT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PENDING_AUTH_TTL_MS = 10 * 60 * 1000;
const AUTH_CODE_TTL_MS = 60 * 1000;

const upstreamTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.literal('Bearer'),
  expires_in: z.number().positive()
});

const upstreamCallbackQuerySchema = z.object({
  state: z.string().min(1),
  code: z.string().min(1).optional(),
  error: z.string().optional()
});

export interface PendingUpstreamAuth {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly clientState?: string;
  readonly clientCodeChallenge: string;
  readonly upstreamCodeVerifier: string;
  readonly expiresAtMs: number;
}

export interface IssuedAuthCode {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly expiresAtMs: number;
}

interface StoredClient {
  readonly client: OAuthClientInformationFull;
  readonly expiresAtMs: number;
}

export interface InMemoryOAuthClientsStoreOptions {
  readonly clock: Clock;
  readonly allowedRedirectOrigins?: readonly string[];
  readonly maxClients?: number;
}

/** Validates an OAuth client redirect_uri submitted during dynamic registration. */
export function isAllowedClientRedirectUri(
  rawUri: string,
  allowedRedirectOrigins: readonly string[] = []
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }

  if (parsed.hash) {
    return false;
  }

  if (parsed.protocol === 'http:') {
    return LOOPBACK_HOSTNAMES.has(parsed.hostname);
  }

  if (parsed.protocol === 'https:') {
    return (
      allowedRedirectOrigins.length === 0 ||
      allowedRedirectOrigins.includes(parsed.origin)
    );
  }

  return false;
}

/**
 * Bounded in-memory OAuth client registry for RFC 7591 Dynamic Client
 * Registration, enforcing strict redirect_uri validation.
 */
export class InMemoryOAuthClientsStore implements OAuthRegisteredClientsStore {
  private readonly clock: Clock;
  private readonly allowedRedirectOrigins: readonly string[];
  private readonly maxClients: number;
  private readonly clients = new Map<string, StoredClient>();

  constructor(options: InMemoryOAuthClientsStoreOptions) {
    this.clock = options.clock;
    this.allowedRedirectOrigins = options.allowedRedirectOrigins ?? [];
    this.maxClients = options.maxClients ?? MAX_REGISTERED_CLIENTS;
  }

  async getClient(
    clientId: string
  ): Promise<OAuthClientInformationFull | undefined> {
    const stored = this.clients.get(clientId);
    if (!stored) {
      return undefined;
    }

    if (stored.expiresAtMs <= this.clock.now()) {
      this.clients.delete(clientId);
      return undefined;
    }

    return stored.client;
  }

  async registerClient(
    client: OAuthClientInformationFull
  ): Promise<OAuthClientInformationFull> {
    if (!client.redirect_uris || client.redirect_uris.length === 0) {
      throw new InvalidClientMetadataError(
        'At least one redirect_uri is required.'
      );
    }

    for (const uri of client.redirect_uris) {
      if (!isAllowedClientRedirectUri(uri, this.allowedRedirectOrigins)) {
        throw new InvalidClientMetadataError(`Disallowed redirect_uri: ${uri}`);
      }
    }

    const nowMs = this.clock.now();
    this.pruneExpired(nowMs);
    if (this.clients.size >= this.maxClients) {
      const oldestKey = this.clients.keys().next().value;
      if (oldestKey !== undefined) {
        this.clients.delete(oldestKey);
      }
    }

    const expiresAtMs =
      client.client_secret_expires_at && client.client_secret_expires_at > 0
        ? client.client_secret_expires_at * 1000
        : nowMs + DEFAULT_CLIENT_TTL_MS;

    this.clients.set(client.client_id, { client, expiresAtMs });
    return client;
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, stored] of this.clients) {
      if (stored.expiresAtMs <= nowMs) {
        this.clients.delete(id);
      }
    }
  }
}

export interface HostedOAuthProviderOptions {
  readonly apiUrl: string;
  readonly publicUrl: string;
  readonly jwtPublicKey: string;
  readonly clock: Clock;
  readonly allowedRedirectOrigins?: readonly string[];
  readonly fetchFn?: typeof fetch;
}

/**
 * MCP OAuth 2.1 provider for hosted Streamable HTTP mode.
 *
 * Bridges standard MCP client OAuth (PKCE + Dynamic Client Registration) to the
 * Photos Drive Web API's stateless Google Sign-In endpoints (/auth/v1/cli/*),
 * keeping all Google secrets and JWT signing keys exclusively on the Web API.
 */
export class HostedOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: InMemoryOAuthClientsStore;

  private readonly apiUrl: string;
  private readonly upstreamCallbackUri: string;
  private readonly jwtPublicKeyPem: string;
  private readonly clock: Clock;
  private readonly fetchFn: typeof fetch;
  private readonly pendingAuths = new Map<string, PendingUpstreamAuth>();
  private readonly authCodes = new Map<string, IssuedAuthCode>();

  private verificationKeyPromise: Promise<CryptoKey> | null = null;

  constructor(options: HostedOAuthProviderOptions) {
    this.apiUrl = options.apiUrl;
    this.upstreamCallbackUri = `${options.publicUrl}/oauth/callback`;
    this.jwtPublicKeyPem = options.jwtPublicKey;
    this.clock = options.clock;
    this.fetchFn = options.fetchFn ?? fetch;
    this.clientsStore = new InMemoryOAuthClientsStore({
      clock: options.clock,
      allowedRedirectOrigins: options.allowedRedirectOrigins
    });
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    const nowMs = this.clock.now();
    this.pruneMap(this.pendingAuths, nowMs);
    if (this.pendingAuths.size >= MAX_PENDING_AUTHS) {
      throw new ServerError('Too many pending sign-in attempts.');
    }

    const upstreamCodeVerifier = generateCodeVerifier();
    const upstreamState = generateState();

    this.pendingAuths.set(upstreamState, {
      clientId: client.client_id,
      redirectUri: params.redirectUri,
      clientState: params.state,
      clientCodeChallenge: params.codeChallenge,
      upstreamCodeVerifier,
      expiresAtMs: nowMs + PENDING_AUTH_TTL_MS
    });

    const upstreamUrl = new URL(`${this.apiUrl}/auth/v1/cli/authorize`);
    upstreamUrl.search = new URLSearchParams({
      redirect_uri: this.upstreamCallbackUri,
      state: upstreamState,
      code_challenge: computeCodeChallenge(upstreamCodeVerifier),
      code_challenge_method: 'S256'
    }).toString();

    res.setHeader('Cache-Control', 'no-store');
    res.redirect(upstreamUrl.toString());
  }

  /**
   * Handles GET /oauth/callback from Photos Drive Web API after Google Sign-In.
   */
  async handleUpstreamCallback(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');

    const parsed = upstreamCallbackQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res
        .status(400)
        .type('text/plain')
        .send('Invalid OAuth callback request.');
      return;
    }

    const pending = this.pendingAuths.get(parsed.data.state);
    this.pendingAuths.delete(parsed.data.state);

    const nowMs = this.clock.now();
    if (!pending || pending.expiresAtMs <= nowMs) {
      res
        .status(400)
        .type('text/plain')
        .send('Sign-in link is invalid or has expired. Please retry.');
      return;
    }

    const redirectToClient = (params: Record<string, string>) => {
      const target = new URL(pending.redirectUri);
      if (pending.clientState) {
        target.searchParams.set('state', pending.clientState);
      }
      for (const [key, value] of Object.entries(params)) {
        target.searchParams.set(key, value);
      }
      res.redirect(target.toString());
    };

    const { code, error } = parsed.data;
    if (error || !code) {
      redirectToClient({ error: error ?? 'access_denied' });
      return;
    }

    try {
      const tokenRes = await this.fetchFn(`${this.apiUrl}/auth/v1/cli/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          code_verifier: pending.upstreamCodeVerifier,
          redirect_uri: this.upstreamCallbackUri
        })
      });

      if (!tokenRes.ok) {
        throw new Error(
          `Upstream token exchange failed (HTTP ${tokenRes.status})`
        );
      }

      const tokens = upstreamTokenResponseSchema.parse(await tokenRes.json());
      await this.verifyAccessToken(tokens.access_token);

      this.pruneMap(this.authCodes, nowMs);
      if (this.authCodes.size >= MAX_AUTH_CODES) {
        throw new Error('Too many pending authorization codes');
      }

      const authCode = generateState();
      this.authCodes.set(authCode, {
        clientId: pending.clientId,
        redirectUri: pending.redirectUri,
        codeChallenge: pending.clientCodeChallenge,
        accessToken: tokens.access_token,
        expiresIn: tokens.expires_in,
        expiresAtMs: nowMs + AUTH_CODE_TTL_MS
      });

      redirectToClient({ code: authCode });
    } catch {
      redirectToClient({ error: 'server_error' });
    }
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const record = this.authCodes.get(authorizationCode);
    if (
      !record ||
      record.expiresAtMs <= this.clock.now() ||
      record.clientId !== client.client_id
    ) {
      this.authCodes.delete(authorizationCode);
      throw new InvalidGrantError('Invalid or expired authorization code.');
    }

    return record.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string
  ): Promise<OAuthTokens> {
    const record = this.authCodes.get(authorizationCode);
    this.authCodes.delete(authorizationCode);

    if (
      !record ||
      record.expiresAtMs <= this.clock.now() ||
      record.clientId !== client.client_id
    ) {
      throw new InvalidGrantError('Invalid or expired authorization code.');
    }

    if (redirectUri && record.redirectUri !== redirectUri) {
      throw new InvalidGrantError('redirect_uri mismatch.');
    }

    return {
      access_token: record.accessToken,
      token_type: 'Bearer',
      expires_in: record.expiresIn
    };
  }

  async exchangeRefreshToken(): Promise<OAuthTokens> {
    throw new UnsupportedGrantTypeError(
      'Refresh tokens are not supported; please sign in again.'
    );
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const key = await this.getVerificationKey();
      const { payload } = await jwtVerify(token, key, {
        algorithms: ['EdDSA'],
        issuer: ACCESS_TOKEN_ISSUER,
        audience: MCP_ACCESS_TOKEN_AUDIENCE,
        currentDate: new Date(this.clock.now())
      });

      if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
        throw new Error('Missing subject claim');
      }

      return {
        token,
        clientId: 'photos-drive-mcp',
        scopes: [],
        expiresAt: payload.exp,
        extra: { subject: payload.sub }
      };
    } catch {
      throw new InvalidTokenError('Invalid or expired access token.');
    }
  }

  private getVerificationKey(): Promise<CryptoKey> {
    if (!this.verificationKeyPromise) {
      this.verificationKeyPromise = importSPKI(
        this.jwtPublicKeyPem,
        'EdDSA'
      ).catch((error) => {
        this.verificationKeyPromise = null;
        throw error;
      });
    }
    return this.verificationKeyPromise;
  }

  private pruneMap<T extends { readonly expiresAtMs: number }>(
    map: Map<string, T>,
    nowMs: number
  ): void {
    for (const [key, entry] of map) {
      if (entry.expiresAtMs <= nowMs) {
        map.delete(key);
      }
    }
  }
}
