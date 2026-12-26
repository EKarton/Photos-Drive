import { createAction, props } from '@ngrx/store';

import { Result } from '../../shared/results/results';
import { TokenResponse } from '../services/webapi.service';

/** An action that authenticates user via unified OAuth 2.1 + PKCE code. */
export const loadAuth = createAction(
  '[Auth] Load auth details from auth code',
  props<{ code: string; codeVerifier: string; redirectUri: string }>(),
);

/** An action that saves the results of authenticating with Web Api. */
export const loadAuthResult = createAction(
  '[Auth] Saves results of getting auth details of a user',
  props<{ result: Result<TokenResponse> }>(),
);
