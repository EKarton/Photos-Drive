/** Built-in static OAuth 2.1 client ID for the Photos Drive Web UI. */
export const WEB_UI_OAUTH_CLIENT_ID = 'photos-drive-web-ui';

/** Fixed callback path on the Web UI origin for OAuth 2.1 redirects. */
export const WEB_UI_OAUTH_CALLBACK_PATH = '/auth/v1/oauth/callback';

export const OAUTH_STATE_STORAGE_KEY = 'oauth_state';
export const OAUTH_CODE_VERIFIER_STORAGE_KEY = 'oauth_code_verifier';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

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
 * Generates a 43-character RFC 7636 PKCE `code_verifier` (256 bits of entropy,
 * base64url-encoded).
 */
export function generateCodeVerifier(
  cryptoObj: Crypto = globalThis.crypto,
): string {
  const bytes = new Uint8Array(32);
  cryptoObj.getRandomValues(bytes);
  return toBase64Url(bytes);
}

/**
 * Computes the RFC 7636 `S256` PKCE `code_challenge` for `codeVerifier`.
 */
export async function computeCodeChallenge(
  codeVerifier: string,
  cryptoObj: Crypto = globalThis.crypto,
): Promise<string> {
  const encoded = new TextEncoder().encode(codeVerifier);
  const digest = await cryptoObj.subtle.digest('SHA-256', encoded);
  return toBase64Url(new Uint8Array(digest));
}

/** Builds the unified OAuth 2.1 authorization URL on `web-api`. */
export function buildOAuthAuthorizeUrl(options: {
  webApiEndpoint: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  selectAccount?: boolean;
}): string {
  const url = new URL(`${options.webApiEndpoint}/auth/v1/oauth/authorize`);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: WEB_UI_OAUTH_CLIENT_ID,
    redirect_uri: options.redirectUri,
    state: options.state,
    code_challenge: options.codeChallenge,
    code_challenge_method: 'S256',
  });
  if (options.selectAccount) {
    params.set('prompt', 'select_account');
  }
  url.search = params.toString();
  return url.toString();
}

/**
 * Generates and persists OAuth `state` + PKCE `code_verifier` in
 * `sessionStorage`, then navigates to `web-api`'s `/auth/v1/oauth/authorize`.
 */
export async function startOAuthLogin(
  windowObj: Window,
  webApiEndpoint: string,
  options: { selectAccount?: boolean; cryptoObj?: Crypto } = {},
): Promise<void> {
  const state = generateOAuthState(options.cryptoObj);
  const codeVerifier = generateCodeVerifier(options.cryptoObj);
  const codeChallenge = await computeCodeChallenge(
    codeVerifier,
    options.cryptoObj,
  );
  const redirectUri = `${windowObj.location.origin}${WEB_UI_OAUTH_CALLBACK_PATH}`;

  windowObj.sessionStorage.setItem(OAUTH_STATE_STORAGE_KEY, state);
  windowObj.sessionStorage.setItem(
    OAUTH_CODE_VERIFIER_STORAGE_KEY,
    codeVerifier,
  );
  windowObj.location.href = buildOAuthAuthorizeUrl({
    webApiEndpoint,
    redirectUri,
    state,
    codeChallenge,
    selectAccount: options.selectAccount,
  });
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
