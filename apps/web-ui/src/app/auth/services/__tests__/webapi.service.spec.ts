import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { environment } from '../../../../environments/environment';
import { WEB_UI_OAUTH_CLIENT_ID } from '../../oauth-state';
import { TokenResponse, WebApiService } from '../webapi.service';

describe('WebApiService', () => {
  let service: WebApiService;
  let httpMock: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        WebApiService,
      ],
    });

    service = TestBed.inject(WebApiService);
    httpMock = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('should exchange OAuth 2.1 PKCE code and load user profile + mapbox token from /api/v1/auth/me', () => {
    const mockCode = 'test-auth-code';
    const mockVerifier = 'test-code-verifier';
    const mockRedirectUri = 'http://localhost:4200/auth/v1/oauth/callback';
    const expectedResponse: TokenResponse = {
      accessToken: 'mockAccessToken',
      userProfileUrl: 'mockUserProfileUrl',
      mapboxApiToken: 'mockMapboxApiToken',
    };

    service
      .fetchAccessToken(mockCode, mockVerifier, mockRedirectUri)
      .subscribe((response) => {
        expect(response).toEqual(expectedResponse);
      });

    const tokenReq = httpMock.expectOne(
      `${environment.webApiEndpoint}/auth/v1/oauth/token`,
    );
    expect(tokenReq.request.method).toBe('POST');
    expect(tokenReq.request.body).toEqual({
      grant_type: 'authorization_code',
      client_id: WEB_UI_OAUTH_CLIENT_ID,
      code: mockCode,
      code_verifier: mockVerifier,
      redirect_uri: mockRedirectUri,
    });
    tokenReq.flush({
      access_token: 'mockAccessToken',
      token_type: 'Bearer',
      expires_in: 3600,
    });

    const meReq = httpMock.expectOne(
      `${environment.webApiEndpoint}/api/v1/auth/me`,
    );
    expect(meReq.request.method).toBe('GET');
    expect(meReq.request.headers.get('Authorization')).toBe(
      'Bearer mockAccessToken',
    );
    meReq.flush({
      userId: 'user-1',
      userProfileUrl: 'mockUserProfileUrl',
      mapboxApiToken: 'mockMapboxApiToken',
    });
  });

  it('should default mapboxApiToken to empty string when omitted by /api/v1/auth/me', () => {
    service
      .fetchAccessToken(
        'test-auth-code',
        'test-code-verifier',
        'http://localhost:4200/auth/v1/oauth/callback',
      )
      .subscribe((response) => {
        expect(response).toEqual({
          accessToken: 'mockAccessToken',
          userProfileUrl: 'mockUserProfileUrl',
          mapboxApiToken: '',
        });
      });

    httpMock
      .expectOne(`${environment.webApiEndpoint}/auth/v1/oauth/token`)
      .flush({
        access_token: 'mockAccessToken',
        token_type: 'Bearer',
        expires_in: 3600,
      });

    httpMock.expectOne(`${environment.webApiEndpoint}/api/v1/auth/me`).flush({
      userId: 'user-1',
      userProfileUrl: 'mockUserProfileUrl',
    });
  });

  it('should handle error response from token exchange', () => {
    service
      .fetchAccessToken(
        'test-auth-code',
        'test-code-verifier',
        'http://localhost:4200/auth/v1/oauth/callback',
      )
      .subscribe({
        next: () => fail('expected an error, not token'),
        error: (error) => {
          expect(error.status).toBe(500);
          expect(error.error).toContain('Server error');
        },
      });

    const req = httpMock.expectOne(
      `${environment.webApiEndpoint}/auth/v1/oauth/token`,
    );

    req.flush('Server error', {
      status: 500,
      statusText: 'Internal Server Error',
    });
  });
});
