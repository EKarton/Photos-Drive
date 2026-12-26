import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual
} from 'crypto';
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE,
  WEB_UI_ACCESS_TOKEN_AUDIENCE
} from '../../utils/accessTokenClaims';

/** Built-in static public OAuth 2.1 client ID for the Photos Drive Web UI. */
export const WEB_UI_OAUTH_CLIENT_ID = 'photos-drive-web-ui';

/** Built-in static public OAuth 2.1 client ID for local stdio MCP / CLI clients. */
export const CLI_OAUTH_CLIENT_ID = 'photos-drive-cli';

/** Fixed callback path on the Web UI origin for OAuth 2.1 redirects. */
export const WEB_UI_OAUTH_CALLBACK_PATH = '/auth/v1/oauth/callback';

/** Returns the exact OAuth 2.1 callback URI allowed for the configured Web UI origin. */
export function getWebUiRedirectUri(corsFrontendEndpoint: string): string {
  return `${new URL(corsFrontendEndpoint).origin}${WEB_UI_OAUTH_CALLBACK_PATH}`;
}

/** Audience for the signed login-state JWT round-tripped through Google. */
export const CLI_LOGIN_STATE_AUDIENCE = 'Photos-Drive-CliLoginState';

/** Audience for the short-lived signed exchange code returned to the client. */
export const CLI_EXCHANGE_CODE_AUDIENCE = 'Photos-Drive-CliExchangeCode';

/** Audience for stateless EdDSA-signed MCP OAuth client_id tokens. */
export const MCP_CLIENT_TOKEN_AUDIENCE = 'Photos-Drive-McpClient';

/** How long a user has to complete Google Sign-In before the state expires. */
export const CLI_LOGIN_STATE_TTL_SECONDS = 10 * 60;

/** How long the signed exchange code can be redeemed for an access token. */
export const CLI_EXCHANGE_CODE_TTL_SECONDS = 60;

/** How long dynamically registered stateless MCP OAuth clients stay valid. */
export const MCP_CLIENT_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost']);

/**
 * Only IPv4 loopback callbacks on non-privileged ports (1024-65535) are
 * allowed for the local CLI flow (RFC 8252), preventing open redirects.
 */
const LOOPBACK_REDIRECT_URI_REGEX =
  /^http:\/\/127\.0\.0\.1:(\d{4,5})\/callback$/;

/** Validates that a URI is an allowed local CLI loopback callback URI. */
export function isValidLoopbackRedirectUri(uri: string): boolean {
  const match = LOOPBACK_REDIRECT_URI_REGEX.exec(uri);
  if (!match) {
    return false;
  }

  const port = Number(match[1]);
  return port >= 1024 && port <= 65535;
}

/** Zod schema for a valid local CLI loopback redirect URI. */
export const loopbackRedirectUriSchema = z
  .string()
  .refine(isValidLoopbackRedirectUri, {
    message: 'Must be http://127.0.0.1:<1024-65535>/callback'
  });

/** Validates a redirect_uri registered by an MCP OAuth 2.1 client. */
export function isAllowedOAuthRedirectUri(
  rawUri: string,
  allowedOrigins: readonly string[] = []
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
      allowedOrigins.length === 0 || allowedOrigins.includes(parsed.origin)
    );
  }

  return false;
}

/**
 * Matches a requested redirect_uri against a registered URI, allowing RFC 8252
 * §7.3 ephemeral port relaxation for loopback hosts (127.0.0.1 / localhost).
 */
export function redirectUriMatches(
  requested: string,
  registered: string
): boolean {
  if (requested === registered) {
    return true;
  }

  let reqUrl: URL;
  let regUrl: URL;
  try {
    reqUrl = new URL(requested);
    regUrl = new URL(registered);
  } catch {
    return false;
  }

  if (
    !LOOPBACK_HOSTNAMES.has(reqUrl.hostname) ||
    !LOOPBACK_HOSTNAMES.has(regUrl.hostname)
  ) {
    return false;
  }

  return (
    reqUrl.protocol === regUrl.protocol &&
    reqUrl.hostname === regUrl.hostname &&
    reqUrl.pathname === regUrl.pathname &&
    reqUrl.search === regUrl.search
  );
}

/** Returns base64url(sha256(value)). */
export function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/** Compares two strings in constant time. */
export function safeEqual(a: string, b: string): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return timingSafeEqual(bufferA, bufferB);
}

/** Checks whether a Google subject ID is permitted by the allow-list. */
export function isSubjectAllowed(
  subject: string,
  allowedSubject: string
): boolean {
  return allowedSubject === '*' || allowedSubject === subject;
}

/** Registered stateless MCP OAuth 2.1 client decoded from its signed client_id. */
export interface McpOAuthClient {
  readonly jti: string;
  readonly clientId: string;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: 'none' | 'client_secret_post';
  readonly secretSalt?: string;
  readonly secretHash?: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const mcpClientPayloadSchema = z.object({
  jti: z.string().min(1),
  r: z.array(z.string().min(1)).min(1),
  m: z.enum(['none', 'client_secret_post']),
  ss: z.string().min(1).optional(),
  sh: z.string().min(1).optional(),
  iat: z.number(),
  exp: z.number()
});

/** Signs a stateless MCP OAuth client_id JWT (and generates client_secret if confidential). */
export async function issueMcpOAuthClient(
  params: {
    redirectUris: readonly string[];
    tokenEndpointAuthMethod: 'none' | 'client_secret_post';
  },
  privateKey: string
): Promise<{
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + MCP_CLIENT_TOKEN_TTL_SECONDS;

  let clientSecret: string | undefined;
  const claims: Record<string, unknown> = {
    r: params.redirectUris,
    m: params.tokenEndpointAuthMethod
  };

  if (params.tokenEndpointAuthMethod === 'client_secret_post') {
    clientSecret = randomBytes(32).toString('base64url');
    const salt = randomBytes(16).toString('base64url');
    claims.ss = salt;
    claims.sh = scryptSync(clientSecret, salt, 32).toString('base64url');
  }

  const clientId = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setJti(randomUUID())
    .setIssuedAt(issuedAt)
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(MCP_CLIENT_TOKEN_AUDIENCE)
    .setExpirationTime(expiresAt)
    .sign(secretKey);

  return { clientId, clientSecret, issuedAt, expiresAt };
}

/** Verifies a stateless MCP OAuth client_id JWT and re-checks allowed redirect origins. */
export async function verifyMcpOAuthClient(
  clientId: string,
  publicKey: string,
  allowedOrigins: readonly string[] = []
): Promise<McpOAuthClient> {
  const key = await importSPKI(publicKey, 'EdDSA');
  const { payload } = await jwtVerify(clientId, key, {
    issuer: ACCESS_TOKEN_ISSUER,
    audience: MCP_CLIENT_TOKEN_AUDIENCE
  });
  const parsed = mcpClientPayloadSchema.parse(payload);

  for (const uri of parsed.r) {
    if (!isAllowedOAuthRedirectUri(uri, allowedOrigins)) {
      throw new Error('Client redirect_uri is no longer allowed');
    }
  }

  return {
    jti: parsed.jti,
    clientId,
    redirectUris: parsed.r,
    tokenEndpointAuthMethod: parsed.m,
    secretSalt: parsed.ss,
    secretHash: parsed.sh,
    issuedAt: parsed.iat,
    expiresAt: parsed.exp
  };
}

/** Verifies a confidential client_secret against the scrypt hash in the signed client_id. */
export function verifyMcpClientSecret(
  clientSecret: string,
  salt: string,
  expectedHash: string
): boolean {
  const derived = scryptSync(clientSecret, salt, 32).toString('base64url');
  return safeEqual(derived, expectedHash);
}

/** Login request carried through the Google OAuth `state` parameter. */
export interface CliLoginState {
  readonly redirectUri: string;
  readonly clientState?: string;
  readonly codeChallenge: string;
  readonly clientJti?: string;
}

/** Signs the login state JWT so it cannot be tampered with in the browser. */
export async function signCliLoginState(
  state: CliLoginState,
  privateKey: string
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');
  const claims: Record<string, unknown> = {
    rdr: state.redirectUri,
    cch: state.codeChallenge
  };
  if (state.clientState) {
    claims.cst = state.clientState;
  }
  if (state.clientJti) {
    claims.cid = state.clientJti;
  }

  return await new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(CLI_LOGIN_STATE_AUDIENCE)
    .setExpirationTime(`${CLI_LOGIN_STATE_TTL_SECONDS}s`)
    .sign(secretKey);
}

function isRedirectUriAllowedForClient(
  redirectUri: string,
  clientJti: string | undefined,
  allowedOrigins: readonly string[],
  webUiRedirectUri?: string
): boolean {
  if (clientJti === WEB_UI_OAUTH_CLIENT_ID) {
    return webUiRedirectUri !== undefined && redirectUri === webUiRedirectUri;
  }
  if (!clientJti || clientJti === CLI_OAUTH_CLIENT_ID) {
    return isValidLoopbackRedirectUri(redirectUri);
  }
  return isAllowedOAuthRedirectUri(redirectUri, allowedOrigins);
}

/** Verifies and decodes a signed login state JWT. */
export async function verifyCliLoginState(
  token: string,
  publicKey: string,
  allowedOrigins: readonly string[] = [],
  webUiRedirectUri?: string
): Promise<CliLoginState> {
  const key = await importSPKI(publicKey, 'EdDSA');
  const { payload } = await jwtVerify(token, key, {
    issuer: ACCESS_TOKEN_ISSUER,
    audience: CLI_LOGIN_STATE_AUDIENCE
  });
  const parsed = z
    .object({
      rdr: z.string().min(1),
      cst: z.string().min(1).optional(),
      cch: z.string().min(1),
      cid: z.string().min(1).optional()
    })
    .parse(payload);

  if (
    !isRedirectUriAllowedForClient(
      parsed.rdr,
      parsed.cid,
      allowedOrigins,
      webUiRedirectUri
    )
  ) {
    throw new Error('Disallowed redirect_uri in login state');
  }

  return {
    redirectUri: parsed.rdr,
    clientState: parsed.cst,
    codeChallenge: parsed.cch,
    clientJti: parsed.cid
  };
}

/** Short-lived exchange code bound to a PKCE challenge, redirect URI, and optional client. */
export interface CliExchangeCode {
  readonly jti: string;
  readonly subject: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly clientJti?: string;
  readonly picture?: string;
  readonly expiresAtMs: number;
}

/** Signs a 60-second PKCE-bound exchange code JWT. */
export async function signCliExchangeCode(
  code: {
    subject: string;
    redirectUri: string;
    codeChallenge: string;
    clientJti?: string;
    picture?: string;
  },
  privateKey: string
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');
  const claims: Record<string, unknown> = {
    rdr: code.redirectUri,
    cch: code.codeChallenge
  };
  if (code.clientJti) {
    claims.cid = code.clientJti;
  }
  if (code.picture) {
    claims.pic = code.picture;
  }

  return await new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setJti(randomUUID())
    .setIssuedAt()
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(CLI_EXCHANGE_CODE_AUDIENCE)
    .setSubject(code.subject)
    .setExpirationTime(`${CLI_EXCHANGE_CODE_TTL_SECONDS}s`)
    .sign(secretKey);
}

/** Verifies and decodes a signed exchange code JWT. */
export async function verifyCliExchangeCode(
  token: string,
  publicKey: string,
  allowedOrigins: readonly string[] = [],
  webUiRedirectUri?: string
): Promise<CliExchangeCode> {
  const key = await importSPKI(publicKey, 'EdDSA');
  const { payload } = await jwtVerify(token, key, {
    issuer: ACCESS_TOKEN_ISSUER,
    audience: CLI_EXCHANGE_CODE_AUDIENCE
  });
  const parsed = z
    .object({
      jti: z.string().min(1),
      sub: z.string().min(1),
      rdr: z.string().min(1),
      cch: z.string().min(1),
      cid: z.string().min(1).optional(),
      pic: z.string().min(1).optional(),
      exp: z.number()
    })
    .parse(payload);

  if (
    !isRedirectUriAllowedForClient(
      parsed.rdr,
      parsed.cid,
      allowedOrigins,
      webUiRedirectUri
    )
  ) {
    throw new Error('Disallowed redirect_uri in exchange code');
  }

  return {
    jti: parsed.jti,
    subject: parsed.sub,
    redirectUri: parsed.rdr,
    codeChallenge: parsed.cch,
    clientJti: parsed.cid,
    picture: parsed.pic,
    expiresAtMs: parsed.exp * 1000
  };
}

/** Signs a short-lived MCP access JWT. */
export async function signMcpAccessToken(
  subject: string,
  privateKey: string,
  ttlSeconds: number
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');

  return await new SignJWT()
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(MCP_ACCESS_TOKEN_AUDIENCE)
    .setSubject(subject)
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secretKey);
}

/** Signs a Web UI access JWT (optionally carrying the user's profile picture URL). */
export async function signWebUiAccessToken(
  subject: string,
  privateKey: string,
  ttlSeconds: number,
  picture?: string
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');
  const claims: Record<string, unknown> = {};
  if (picture) {
    claims.picture = picture;
  }

  return await new SignJWT(claims)
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(WEB_UI_ACCESS_TOKEN_AUDIENCE)
    .setSubject(subject)
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(secretKey);
}
