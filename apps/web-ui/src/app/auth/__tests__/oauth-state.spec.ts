import {
  buildOAuthAuthorizeUrl,
  computeCodeChallenge,
  generateCodeVerifier,
  generateOAuthState,
  getSafeRedirectPath,
  OAUTH_CODE_VERIFIER_STORAGE_KEY,
  OAUTH_STATE_STORAGE_KEY,
  startOAuthLogin,
  WEB_UI_OAUTH_CALLBACK_PATH,
  WEB_UI_OAUTH_CLIENT_ID,
} from '../oauth-state';

describe('oauth-state helpers', () => {
  describe('generateOAuthState', () => {
    it('should generate a 48-char hex string using crypto.getRandomValues', () => {
      const state = generateOAuthState();

      expect(state).toMatch(/^[0-9a-f]{48}$/);
      expect(generateOAuthState()).not.toEqual(state);
    });
  });

  describe('generateCodeVerifier & computeCodeChallenge', () => {
    it('should generate a 43-char base64url PKCE verifier and matching RFC 7636 S256 challenge', async () => {
      const verifier = generateCodeVerifier();
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(generateCodeVerifier()).not.toEqual(verifier);

      // RFC 7636 Appendix B test vector
      const rfcVerifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
      const challenge = await computeCodeChallenge(rfcVerifier);
      expect(challenge).toEqual('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });
  });

  describe('buildOAuthAuthorizeUrl', () => {
    it('should build an OAuth 2.1 PKCE authorize URL without prompt by default', () => {
      const url = new URL(
        buildOAuthAuthorizeUrl({
          webApiEndpoint: 'https://api.example.com',
          redirectUri: 'https://photos.example.com/auth/v1/oauth/callback',
          state: 'state-123',
          codeChallenge: 'challenge-abc',
        }),
      );

      expect(url.origin + url.pathname).toEqual(
        'https://api.example.com/auth/v1/oauth/authorize',
      );
      expect(url.searchParams.get('response_type')).toEqual('code');
      expect(url.searchParams.get('client_id')).toEqual(WEB_UI_OAUTH_CLIENT_ID);
      expect(url.searchParams.get('redirect_uri')).toEqual(
        'https://photos.example.com/auth/v1/oauth/callback',
      );
      expect(url.searchParams.get('state')).toEqual('state-123');
      expect(url.searchParams.get('code_challenge')).toEqual('challenge-abc');
      expect(url.searchParams.get('code_challenge_method')).toEqual('S256');
      expect(url.searchParams.get('prompt')).toBeNull();
    });

    it('should include prompt=select_account when selectAccount is true', () => {
      const url = new URL(
        buildOAuthAuthorizeUrl({
          webApiEndpoint: 'https://api.example.com',
          redirectUri: 'https://photos.example.com/auth/v1/oauth/callback',
          state: 'state-123',
          codeChallenge: 'challenge-abc',
          selectAccount: true,
        }),
      );

      expect(url.searchParams.get('prompt')).toEqual('select_account');
    });
  });

  describe('startOAuthLogin', () => {
    it('should persist state + code verifier in sessionStorage and redirect', async () => {
      const storage = new Map<string, string>();
      const fakeWindow = {
        location: { origin: 'https://photos.example.com', href: '' },
        sessionStorage: {
          setItem: (k: string, v: string) => storage.set(k, v),
        },
      } as unknown as Window;

      await startOAuthLogin(fakeWindow, 'https://api.example.com', {
        selectAccount: true,
      });

      const savedState = storage.get(OAUTH_STATE_STORAGE_KEY);
      const savedVerifier = storage.get(OAUTH_CODE_VERIFIER_STORAGE_KEY);
      expect(savedState).toMatch(/^[0-9a-f]{48}$/);
      expect(savedVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

      const redirected = new URL(fakeWindow.location.href);
      expect(redirected.origin + redirected.pathname).toEqual(
        'https://api.example.com/auth/v1/oauth/authorize',
      );
      expect(redirected.searchParams.get('redirect_uri')).toEqual(
        `https://photos.example.com${WEB_UI_OAUTH_CALLBACK_PATH}`,
      );
      expect(redirected.searchParams.get('state')).toEqual(savedState!);
      expect(redirected.searchParams.get('prompt')).toEqual('select_account');
      expect(redirected.searchParams.get('code_challenge')).toEqual(
        await computeCodeChallenge(savedVerifier!),
      );
    });
  });

  describe('getSafeRedirectPath', () => {
    it('should return valid internal paths unchanged', () => {
      expect(getSafeRedirectPath('/albums/123:456')).toEqual('/albums/123:456');
      expect(getSafeRedirectPath('/map')).toEqual('/map');
    });

    it('should fall back for missing, external, or protocol-relative paths', () => {
      expect(getSafeRedirectPath(null)).toEqual('/albums/root');
      expect(getSafeRedirectPath('')).toEqual('/albums/root');
      expect(getSafeRedirectPath('https://evil.com')).toEqual('/albums/root');
      expect(getSafeRedirectPath('//evil.com/phish')).toEqual('/albums/root');
      expect(getSafeRedirectPath('/\\evil.com')).toEqual('/albums/root');
      expect(getSafeRedirectPath('albums/root', '/home')).toEqual('/home');
    });
  });
});
