import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { map, Observable, switchMap } from 'rxjs';

import { environment } from '../../../environments/environment';
import { WEB_UI_OAUTH_CLIENT_ID } from '../oauth-state';

export interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number;
}

export interface AuthMeResponse {
  userId: string;
  userProfileUrl: string;
  mapboxApiToken?: string;
}

export interface TokenResponse {
  accessToken: string;
  userProfileUrl: string;
  mapboxApiToken: string;
}

@Injectable({ providedIn: 'root' })
export class WebApiService {
  private readonly httpClient = inject(HttpClient);

  fetchAccessToken(
    code: string,
    codeVerifier: string,
    redirectUri: string,
  ): Observable<TokenResponse> {
    const tokenUrl = `${environment.webApiEndpoint}/auth/v1/oauth/token`;
    const meUrl = `${environment.webApiEndpoint}/api/v1/auth/me`;

    return this.httpClient
      .post<OAuthTokenResponse>(tokenUrl, {
        grant_type: 'authorization_code',
        client_id: WEB_UI_OAUTH_CLIENT_ID,
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
      })
      .pipe(
        switchMap((oauthToken) =>
          this.httpClient
            .get<AuthMeResponse>(meUrl, {
              headers: {
                Authorization: `Bearer ${oauthToken.access_token}`,
              },
            })
            .pipe(
              map((me) => ({
                accessToken: oauthToken.access_token,
                userProfileUrl: me.userProfileUrl,
                mapboxApiToken: me.mapboxApiToken ?? '',
              })),
            ),
        ),
      );
  }
}
