import { generateOAuthState, getSafeRedirectPath } from '../oauth-state';

describe('oauth-state helpers', () => {
  describe('generateOAuthState', () => {
    it('should generate a 48-char hex string using crypto.getRandomValues', () => {
      const state = generateOAuthState();

      expect(state).toMatch(/^[0-9a-f]{48}$/);
      expect(generateOAuthState()).not.toEqual(state);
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
