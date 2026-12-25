/**
 * Generates a cryptographically strong random OAuth `state` parameter
 * (192 bits of entropy, hex-encoded).
 */
export function generateOAuthState(
  cryptoObj: Crypto = globalThis.crypto,
): string {
  const bytes = new Uint8Array(24);
  cryptoObj.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Validates that a saved post-login redirect path is a safe internal app path.
 * Rejects absolute URLs, protocol-relative URLs (`//...`), and backslashes.
 */
export function getSafeRedirectPath(
  rawPath: string | null,
  fallback = '/albums/root',
): string {
  if (
    !rawPath ||
    !rawPath.startsWith('/') ||
    rawPath.startsWith('//') ||
    rawPath.includes('\\')
  ) {
    return fallback;
  }

  return rawPath;
}
