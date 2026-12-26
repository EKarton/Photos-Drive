import { Result, toSuccess } from '../../../shared/results/results';
import { TokenResponse } from '../../services/webapi.service';
import { loadAuth, loadAuthResult } from '../auth.actions';

describe('Auth Actions', () => {
  describe('loadAuth', () => {
    it('should create an action to load auth details', () => {
      const code = 'test-auth-code';
      const codeVerifier = 'test-code-verifier';
      const redirectUri = 'http://localhost:4200/auth/v1/oauth/callback';
      const action = loadAuth({ code, codeVerifier, redirectUri });

      expect(action.type).toBe('[Auth] Load auth details from auth code');
      expect(action.code).toBe(code);
      expect(action.codeVerifier).toBe(codeVerifier);
      expect(action.redirectUri).toBe(redirectUri);
    });
  });

  describe('loadAuthResult', () => {
    it('should create an action to save auth results', () => {
      const result: Result<TokenResponse> = toSuccess({
        accessToken: 'mockAccessToken',
        userProfileUrl: 'http://profile.com/1',
        mapboxApiToken: 'mockMapboxApiToken',
      });
      const action = loadAuthResult({ result });

      expect(action.type).toBe(
        '[Auth] Saves results of getting auth details of a user',
      );
      expect(action.result).toEqual(result);
    });
  });
});
