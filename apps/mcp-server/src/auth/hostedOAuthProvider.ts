import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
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
import {
  EncryptJWT,
  importSPKI,
  jwtDecrypt,
  jwtVerify,
  SignJWT,
  type CryptoKey
} from 'jose';
import { z } from 'zod';
import type { Clock } from './clock.js';
import {
  computeCodeChallenge,
  generateCodeVerifier,
  safeEqual
} from './pkce.js';

const ACCESS_TOKEN_ISSUER = 'Photos-Drive';
const MCP_ACCESS_TOKEN_AUDIENCE = 'Photos-Drive-Mcp';

const STATELESS_CLIENT_ISSUER = 'Photos-Drive-Mcp-Client';
const STATELESS_STATE_AUDIENCE = 'Photos-Drive-Mcp-OAuthState';
const STATELESS_CODE_AUDIENCE = 'Photos-Drive-Mcp-OAuthCode';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);
const DEFAULT_CLIENT_TTL_SECONDS = 30 * 24 * 60 * 60;
const PENDING_AUTH_TTL_SECONDS = 10 * 60;
const AUTH_CODE_TTL_SECONDS = 60;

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

const clientTokenPayloadSchema = z.object({
  r: z.array(z.string().min(1)).min(1),
  m: z.string().min(1),
  sid: z.string().min(1).optional(),
  iat: z.number().optional(),
  exp: z.number().optional()
});

const pendingAuthPayloadSchema = z.object({
  ch: z.string().min(1),
  rdr: z.string().min(1),
  cst: z.string().optional(),
  cch: z.string().min(1),
  uv: z.string().min(1)
});

const authCodePayloadSchema = z.object({
  jti: z.string().min(1),
  ch: z.string().min(1),
  rdr: z.string().min(1),
  cch: z.string().min(1),
  tok: z.string().min(1),
  expIn: z.number().positive(),
  exp: z.number()
});

function deriveKey(secret: string, purpose: string): Uint8Array {
  return new Uint8Array(
    createHash('sha256').update(`${purpose}:${secret}`).digest()
  );
}

function hashClientId(clientId: string): string {
  return createHash('sha256').update(clientId).digest('base64url');
}

function deriveClientSecret(clientKey: Uint8Array, secretId: string): string {
  return createHmac('sha256', clientKey).update(secretId).digest('hex');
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

export interface StatelessOAuthClientsStoreOptions {
  readonly oauthSecret: string;
  readonly clock: Clock;
  readonly allowedRedirectOrigins?: readonly string[];
}

/**
 * Stateless RFC 7591 Dynamic Client Registration store.
 *
 * Encodes registered client metadata into a signed HS256 JWT returned as
 * `client_id` (and HMAC-derives `client_secret` for confidential clients), so
 * registrations survive restarts and work across any replica with zero storage.
 */
export class StatelessOAuthClientsStore implements OAuthRegisteredClientsStore {
  private readonly clientKey: Uint8Array;
  private readonly clock: Clock;
  private readonly allowedRedirectOrigins: readonly string[];

  constructor(options: StatelessOAuthClientsStoreOptions) {
    this.clientKey = deriveKey(options.oauthSecret, 'photos-drive-mcp:client');
    this.clock = options.clock;
    this.allowedRedirectOrigins = options.allowedRedirectOrigins ?? [];
  }

  async getClient(
    clientId: string
  ): Promise<OAuthClientInformationFull | undefined> {
    try {
      const { payload } = await jwtVerify(clientId, this.clientKey, {
        algorithms: ['HS256'],
        issuer: STATELESS_CLIENT_ISSUER,
        currentDate: new Date(this.clock.now())
      });

      const parsed = clientTokenPayloadSchema.parse(payload);
      for (const uri of parsed.r) {
        if (!isAllowedClientRedirectUri(uri, this.allowedRedirectOrigins)) {
          return undefined;
        }
      }

      const clientSecret = parsed.sid
        ? deriveClientSecret(this.clientKey, parsed.sid)
        : undefined;

      return {
        client_id: clientId,
        client_id_issued_at: parsed.iat,
        redirect_uris: parsed.r,
        token_endpoint_auth_method: parsed.m,
        client_secret: clientSecret,
        client_secret_expires_at: clientSecret ? parsed.exp : undefined
      };
    } catch {
      return undefined;
    }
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

    const nowSec = Math.floor(this.clock.now() / 1000);
    const authMethod =
      client.token_endpoint_auth_method ?? 'client_secret_post';
    const isPublicClient = authMethod === 'none';
    const expSec =
      client.client_secret_expires_at &&
      client.client_secret_expires_at > nowSec
        ? client.client_secret_expires_at
        : nowSec + DEFAULT_CLIENT_TTL_SECONDS;

    const secretId = isPublicClient
      ? undefined
      : randomBytes(16).toString('base64url');
    const clientSecret = secretId
      ? deriveClientSecret(this.clientKey, secretId)
      : undefined;

    const claims: Record<string, unknown> = {
      r: client.redirect_uris,
      m: authMethod
    };
    if (secretId) {
      claims.sid = secretId;
    }

    const signedClientId = await new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt(nowSec)
      .setIssuer(STATELESS_CLIENT_ISSUER)
      .setExpirationTime(expSec)
      .sign(this.clientKey);

    return {
      ...client,
      client_id: signedClientId,
      client_id_issued_at: nowSec,
      token_endpoint_auth_method: authMethod,
      client_secret: clientSecret,
      client_secret_expires_at: clientSecret ? expSec : undefined
    };
  }
}

export interface HostedOAuthProviderOptions {
  readonly apiUrl: string;
  readonly publicUrl: string;
  readonly jwtPublicKey: string;
  readonly oauthSecret: string;
  readonly clock: Clock;
  readonly allowedRedirectOrigins?: readonly string[];
  readonly fetchFn?: typeof fetch;
}

/**
 * Stateless MCP OAuth 2.1 provider for hosted Streamable HTTP mode.
 *
 * Bridges standard MCP client OAuth (PKCE + Dynamic Client Registration) to the
 * Photos Drive Web API's stateless Google Sign-In endpoints (/auth/v1/cli/*).
 * All OAuth handshake state is carried in domain-separated signed/encrypted
 * JWS/JWE tokens so any replica can handle any step with zero external store.
 */
export class HostedOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: StatelessOAuthClientsStore;

  private readonly apiUrl: string;
  private readonly upstreamCallbackUri: string;
  private readonly jwtPublicKeyPem: string;
  private readonly stateKey: Uint8Array;
  private readonly codeKey: Uint8Array;
  private readonly clock: Clock;
  private readonly fetchFn: typeof fetch;
  private readonly consumedCodeJtis = new Map<string, number>();

  private verificationKeyPromise: Promise<CryptoKey> | null = null;

  constructor(options: HostedOAuthProviderOptions) {
    this.apiUrl = options.apiUrl;
    this.upstreamCallbackUri = `${options.publicUrl}/oauth/callback`;
    this.jwtPublicKeyPem = options.jwtPublicKey;
    this.stateKey = deriveKey(options.oauthSecret, 'photos-drive-mcp:state');
    this.codeKey = deriveKey(options.oauthSecret, 'photos-drive-mcp:code');
    this.clock = options.clock;
    this.fetchFn = options.fetchFn ?? fetch;
    this.clientsStore = new StatelessOAuthClientsStore({
      oauthSecret: options.oauthSecret,
      clock: options.clock,
      allowedRedirectOrigins: options.allowedRedirectOrigins
    });
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response
  ): Promise<void> {
    const nowSec = Math.floor(this.clock.now() / 1000);
    const upstreamCodeVerifier = generateCodeVerifier();

    const stateClaims: Record<string, unknown> = {
      ch: hashClientId(client.client_id),
      rdr: params.redirectUri,
      cch: params.codeChallenge,
      uv: upstreamCodeVerifier
    };
    if (params.state) {
      stateClaims.cst = params.state;
    }

    const encryptedState = await new EncryptJWT(stateClaims)
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setIssuedAt(nowSec)
      .setAudience(STATELESS_STATE_AUDIENCE)
      .setExpirationTime(nowSec + PENDING_AUTH_TTL_SECONDS)
      .encrypt(this.stateKey);

    const upstreamUrl = new URL(`${this.apiUrl}/auth/v1/cli/authorize`);
    upstreamUrl.search = new URLSearchParams({
      redirect_uri: this.upstreamCallbackUri,
      state: encryptedState,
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

    const parsedQuery = upstreamCallbackQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res
        .status(400)
        .type('text/plain')
        .send('Invalid OAuth callback request.');
      return;
    }

    const nowMs = this.clock.now();
    let pending: z.infer<typeof pendingAuthPayloadSchema>;
    try {
      const { payload } = await jwtDecrypt(
        parsedQuery.data.state,
        this.stateKey,
        {
          audience: STATELESS_STATE_AUDIENCE,
          currentDate: new Date(nowMs)
        }
      );
      pending = pendingAuthPayloadSchema.parse(payload);
    } catch {
      res
        .status(400)
        .type('text/plain')
        .send('Sign-in link is invalid or has expired. Please retry.');
      return;
    }

    const redirectToClient = (params: Record<string, string>) => {
      const target = new URL(pending.rdr);
      if (pending.cst) {
        target.searchParams.set('state', pending.cst);
      }
      for (const [key, value] of Object.entries(params)) {
        target.searchParams.set(key, value);
      }
      res.redirect(target.toString());
    };

    const { code, error } = parsedQuery.data;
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
          code_verifier: pending.uv,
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

      const nowSec = Math.floor(nowMs / 1000);
      const encryptedCode = await new EncryptJWT({
        ch: pending.ch,
        rdr: pending.rdr,
        cch: pending.cch,
        tok: tokens.access_token,
        expIn: tokens.expires_in
      })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setJti(randomUUID())
        .setIssuedAt(nowSec)
        .setAudience(STATELESS_CODE_AUDIENCE)
        .setExpirationTime(nowSec + AUTH_CODE_TTL_SECONDS)
        .encrypt(this.codeKey);

      redirectToClient({ code: encryptedCode });
    } catch {
      redirectToClient({ error: 'server_error' });
    }
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<string> {
    const record = await this.decryptAuthCode(client, authorizationCode);
    return record.cch;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string
  ): Promise<OAuthTokens> {
    const record = await this.decryptAuthCode(client, authorizationCode);

    if (redirectUri && record.rdr !== redirectUri) {
      throw new InvalidGrantError('redirect_uri mismatch.');
    }

    this.consumedCodeJtis.set(record.jti, record.exp * 1000);

    return {
      access_token: record.tok,
      token_type: 'Bearer',
      expires_in: record.expIn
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

  private async decryptAuthCode(
    client: OAuthClientInformationFull,
    authorizationCode: string
  ): Promise<z.infer<typeof authCodePayloadSchema>> {
    const nowMs = this.clock.now();
    this.pruneConsumedJtis(nowMs);

    let record: z.infer<typeof authCodePayloadSchema>;
    try {
      const { payload } = await jwtDecrypt(authorizationCode, this.codeKey, {
        audience: STATELESS_CODE_AUDIENCE,
        currentDate: new Date(nowMs)
      });
      record = authCodePayloadSchema.parse(payload);
    } catch {
      throw new InvalidGrantError('Invalid or expired authorization code.');
    }

    if (
      !safeEqual(record.ch, hashClientId(client.client_id)) ||
      this.consumedCodeJtis.has(record.jti)
    ) {
      throw new InvalidGrantError('Invalid or expired authorization code.');
    }

    return record;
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

  private pruneConsumedJtis(nowMs: number): void {
    for (const [jti, expiresAtMs] of this.consumedCodeJtis) {
      if (expiresAtMs <= nowMs) {
        this.consumedCodeJtis.delete(jti);
      }
    }
  }
}
