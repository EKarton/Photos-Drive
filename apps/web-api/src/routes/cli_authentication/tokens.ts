import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from 'jose';
import { z } from 'zod';
import {
  ACCESS_TOKEN_ISSUER,
  MCP_ACCESS_TOKEN_AUDIENCE
} from '../../utils/accessTokenClaims';

/** Audience for the signed login-state JWT round-tripped through Google. */
export const CLI_LOGIN_STATE_AUDIENCE = 'Photos-Drive-CliLoginState';

/** Audience for the short-lived signed exchange code returned to loopback. */
export const CLI_EXCHANGE_CODE_AUDIENCE = 'Photos-Drive-CliExchangeCode';

/** How long a user has to complete Google Sign-In before the state expires. */
export const CLI_LOGIN_STATE_TTL_SECONDS = 10 * 60;

/** How long the signed exchange code can be redeemed for an access token. */
export const CLI_EXCHANGE_CODE_TTL_SECONDS = 60;

/**
 * Only IPv4 loopback callbacks on non-privileged ports (1024-65535) are
 * allowed (RFC 8252), preventing open redirects and IPv6/hostname ambiguity.
 */
const LOOPBACK_REDIRECT_URI_REGEX =
  /^http:\/\/127\.0\.0\.1:(\d{4,5})\/callback$/;

/** Validates that a URI is an allowed loopback callback URI. */
export function isValidLoopbackRedirectUri(uri: string): boolean {
  const match = LOOPBACK_REDIRECT_URI_REGEX.exec(uri);
  if (!match) {
    return false;
  }

  const port = Number(match[1]);
  return port >= 1024 && port <= 65535;
}

/**
 * Validates that a URI is either an RFC 8252 IPv4 loopback callback or an exact
 * match in the configured hosted MCP callback allowlist.
 */
export function isValidCliRedirectUri(
  uri: string,
  allowedRedirectUris: readonly string[] = []
): boolean {
  return isValidLoopbackRedirectUri(uri) || allowedRedirectUris.includes(uri);
}

/** Zod schema for a valid CLI / hosted MCP redirect URI. */
export function createCliRedirectUriSchema(
  allowedRedirectUris: readonly string[] = []
) {
  return z
    .string()
    .refine((uri) => isValidCliRedirectUri(uri, allowedRedirectUris), {
      message:
        'Must be http://127.0.0.1:<1024-65535>/callback or an allowed hosted callback URI'
    });
}

/** Zod schema for a valid loopback redirect URI. */
export const loopbackRedirectUriSchema = createCliRedirectUriSchema();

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

/** Login request carried through the Google OAuth `state` parameter. */
export interface CliLoginState {
  readonly redirectUri: string;
  readonly clientState: string;
  readonly codeChallenge: string;
}

/** Verifies and decodes a signed login state JWT. */
export async function verifyCliLoginState(
  token: string,
  publicKey: string,
  allowedRedirectUris: readonly string[] = []
): Promise<CliLoginState> {
  const key = await importSPKI(publicKey, 'EdDSA');
  const { payload } = await jwtVerify(token, key, {
    issuer: ACCESS_TOKEN_ISSUER,
    audience: CLI_LOGIN_STATE_AUDIENCE
  });
  const parsed = z
    .object({
      rdr: createCliRedirectUriSchema(allowedRedirectUris),
      cst: z.string().min(1),
      cch: z.string().min(1)
    })
    .parse(payload);

  return {
    redirectUri: parsed.rdr,
    clientState: parsed.cst,
    codeChallenge: parsed.cch
  };
}

/** Signs the login state JWT so it cannot be tampered with in the browser. */
export async function signCliLoginState(
  state: CliLoginState,
  privateKey: string
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');

  return await new SignJWT({
    rdr: state.redirectUri,
    cst: state.clientState,
    cch: state.codeChallenge
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuedAt()
    .setIssuer(ACCESS_TOKEN_ISSUER)
    .setAudience(CLI_LOGIN_STATE_AUDIENCE)
    .setExpirationTime(`${CLI_LOGIN_STATE_TTL_SECONDS}s`)
    .sign(secretKey);
}

/** Short-lived exchange code bound to a PKCE challenge and callback URI. */
export interface CliExchangeCode {
  readonly jti: string;
  readonly subject: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly expiresAtMs: number;
}

/** Signs a 60-second PKCE-bound exchange code JWT. */
export async function signCliExchangeCode(
  code: {
    subject: string;
    redirectUri: string;
    codeChallenge: string;
  },
  privateKey: string
): Promise<string> {
  const secretKey = await importPKCS8(privateKey, 'EdDSA');

  return await new SignJWT({
    rdr: code.redirectUri,
    cch: code.codeChallenge
  })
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
  allowedRedirectUris: readonly string[] = []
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
      rdr: createCliRedirectUriSchema(allowedRedirectUris),
      cch: z.string().min(1),
      exp: z.number()
    })
    .parse(payload);

  return {
    jti: parsed.jti,
    subject: parsed.sub,
    redirectUri: parsed.rdr,
    codeChallenge: parsed.cch,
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
