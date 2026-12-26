import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Generates a PKCE code verifier (RFC 7636). */
export function generateCodeVerifier(): string {
  return randomBytes(32).toString('base64url');
}

/** Derives the S256 PKCE code challenge from a verifier. */
export function computeCodeChallenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier).digest('base64url');
}

/** Generates an unguessable `state` value to protect the login redirect. */
export function generateState(): string {
  return randomBytes(24).toString('base64url');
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
