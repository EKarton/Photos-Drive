import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Map as ImmutableMap } from 'immutable';
import { BehaviorSubject } from 'rxjs';

import { WINDOW } from '../../../app.tokens';
import {
  OAUTH_CODE_VERIFIER_STORAGE_KEY,
  OAUTH_STATE_STORAGE_KEY,
  WEB_UI_OAUTH_CALLBACK_PATH,
} from '../../oauth-state';
import { authActions, authState } from '../../store';
import { CallbackPageComponent } from '../callback-page.component';

describe('CallbackPageComponent', () => {
  let router: jasmine.SpyObj<Router>;
  let mockLocalStorageGetItem: jasmine.Spy;
  let mockLocalStorageRemoveItem: jasmine.Spy;
  let mockSessionStorageGetItem: jasmine.Spy;
  let mockSessionStorageRemoveItem: jasmine.Spy;
  let queryParamMapSubject: BehaviorSubject<Params>;

  beforeEach(() => {
    mockLocalStorageGetItem = jasmine.createSpy('getItem');
    mockLocalStorageRemoveItem = jasmine.createSpy('removeItem');
    mockSessionStorageGetItem = jasmine.createSpy('getItem');
    mockSessionStorageRemoveItem = jasmine.createSpy('removeItem');

    router = jasmine.createSpyObj('Router', ['navigate']);
    queryParamMapSubject = new BehaviorSubject(
      ImmutableMap({
        code: 'test-auth-code',
        state: 'test-state',
      }) as unknown as Params,
    );
    mockSessionStorageGetItem.and.callFake((key: string) => {
      if (key === OAUTH_STATE_STORAGE_KEY) {
        return 'test-state';
      }
      if (key === OAUTH_CODE_VERIFIER_STORAGE_KEY) {
        return 'test-code-verifier';
      }
      return null;
    });

    TestBed.configureTestingModule({
      imports: [CallbackPageComponent],
      providers: [
        { provide: Router, useValue: router },
        {
          provide: ActivatedRoute,
          useValue: {
            queryParamMap: queryParamMapSubject.asObservable(),
          },
        },
        provideMockStore({
          selectors: [{ selector: authState.selectAuthToken, value: '' }],
        }),
        {
          provide: WINDOW,
          useValue: {
            location: { origin: 'http://localhost:4200' },
            localStorage: {
              getItem: mockLocalStorageGetItem,
              removeItem: mockLocalStorageRemoveItem,
            },
            sessionStorage: {
              getItem: mockSessionStorageGetItem,
              removeItem: mockSessionStorageRemoveItem,
            },
          },
        },
      ],
    }).compileComponents();
  });

  it('should dispatch auth.loadAuth action given valid code, state, and PKCE verifier', () => {
    const store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(mockSessionStorageRemoveItem).toHaveBeenCalledWith(
      OAUTH_STATE_STORAGE_KEY,
    );
    expect(mockSessionStorageRemoveItem).toHaveBeenCalledWith(
      OAUTH_CODE_VERIFIER_STORAGE_KEY,
    );
    expect(store.dispatch).toHaveBeenCalledWith(
      authActions.loadAuth({
        code: 'test-auth-code',
        codeVerifier: 'test-code-verifier',
        redirectUri: `http://localhost:4200${WEB_UI_OAUTH_CALLBACK_PATH}`,
      }),
    );
  });

  it('should navigate to default redirect path with replaceUrl when auth token is available', () => {
    const store = TestBed.inject(MockStore);
    store.overrideSelector(authState.selectAuthToken, 'mockAccessToken');

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(mockLocalStorageRemoveItem).toHaveBeenCalledWith(
      'auth_redirect_path',
    );
    expect(router.navigate).toHaveBeenCalledWith(['/albums/root'], {
      replaceUrl: true,
    });
  });

  it('should navigate to custom safe redirect path if set in localStorage', () => {
    const store = TestBed.inject(MockStore);
    store.overrideSelector(authState.selectAuthToken, 'mockAccessToken');
    mockLocalStorageGetItem.and.returnValue('/custom/path');

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(router.navigate).toHaveBeenCalledWith(['/custom/path'], {
      replaceUrl: true,
    });
  });

  it('should ignore unsafe redirect paths and fall back to /albums/root', () => {
    const store = TestBed.inject(MockStore);
    store.overrideSelector(authState.selectAuthToken, 'mockAccessToken');
    mockLocalStorageGetItem.and.returnValue('//evil.com/steal');

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(router.navigate).toHaveBeenCalledWith(['/albums/root'], {
      replaceUrl: true,
    });
  });

  it('should not navigate if auth token is empty', () => {
    const store = TestBed.inject(MockStore);
    store.overrideSelector(authState.selectAuthToken, '');

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('should fail closed and navigate to / if oauth state mismatches', () => {
    const store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    mockSessionStorageGetItem.and.callFake((key: string) =>
      key === OAUTH_STATE_STORAGE_KEY
        ? 'different-state'
        : 'test-code-verifier',
    );

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });

  it('should fail closed and navigate to / if sessionStorage has no oauth_state', () => {
    const store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    mockSessionStorageGetItem.and.returnValue(null);

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });

  it('should fail closed and navigate to / if sessionStorage has no oauth_code_verifier', () => {
    const store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    mockSessionStorageGetItem.and.callFake((key: string) =>
      key === OAUTH_STATE_STORAGE_KEY ? 'test-state' : null,
    );

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });

  it('should fail closed and navigate to / if authorization code is missing', () => {
    const store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    queryParamMapSubject.next(
      ImmutableMap({ state: 'test-state' }) as unknown as Params,
    );

    const fixture = TestBed.createComponent(CallbackPageComponent);
    fixture.detectChanges();

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/'], { replaceUrl: true });
  });
});
