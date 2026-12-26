import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';

import { environment } from '../../../environments/environment';
import { WINDOW } from '../../app.tokens';
import {
  OAUTH_CODE_VERIFIER_STORAGE_KEY,
  OAUTH_STATE_STORAGE_KEY,
  WEB_UI_OAUTH_CLIENT_ID,
} from '../../auth/oauth-state';
import { themeState } from '../../themes/store';
import { HomePageComponent } from '../home-page.component';

describe('HomePageComponent', () => {
  let component: HomePageComponent;
  let fixture: ComponentFixture<HomePageComponent>;
  let mockWindow: {
    localStorage: { removeItem: jasmine.Spy };
    sessionStorage: { setItem: jasmine.Spy };
    pageYOffset: number;
    location: { origin: string; href: string; pathname: string };
  };

  beforeEach(async () => {
    mockWindow = {
      location: { origin: 'http://localhost:4200', href: '', pathname: '' },
      pageYOffset: 0,
      localStorage: { removeItem: jasmine.createSpy('removeItem') },
      sessionStorage: { setItem: jasmine.createSpy('setItem') },
    };

    await TestBed.configureTestingModule({
      imports: [HomePageComponent],
      providers: [
        {
          provide: WINDOW,
          useValue: mockWindow,
        },
        provideMockStore({
          initialState: {
            [themeState.FEATURE_KEY]: themeState.initialState,
          },
        }),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HomePageComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create component', () => {
    expect(component).toBeTruthy();
  });

  it('should have no shadow and bg-base-300 initially', () => {
    const header: HTMLElement = fixture.nativeElement.querySelector('header');

    expect(header.classList.contains('shadow-none')).toBeTrue();
    expect(header.classList.contains('bg-base-300')).toBeTrue();
    expect(header.classList.contains('shadow-md')).toBeFalse();
    expect(header.classList.contains('bg-base-200')).toBeFalse();
  });

  it('should add shadow and bg-base-200 when scrolled', () => {
    const header: HTMLElement = fixture.nativeElement.querySelector('header');

    // Simulate scroll down
    Object.defineProperty(mockWindow, 'pageYOffset', {
      configurable: true,
      get: () => 100,
    });
    window.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();

    expect(header.classList.contains('shadow-md')).toBeTrue();
    expect(header.classList.contains('bg-base-200')).toBeTrue();
    expect(header.classList.contains('shadow-none')).toBeFalse();
    expect(header.classList.contains('bg-base-300')).toBeFalse();
  });

  it('should remove shadow and revert to bg-base-300 when scroll is at top', () => {
    const header: HTMLElement = fixture.nativeElement.querySelector('header');

    // Scroll down first
    Object.defineProperty(mockWindow, 'pageYOffset', {
      configurable: true,
      get: () => 100,
    });
    window.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();

    // Scroll back to top
    Object.defineProperty(mockWindow, 'pageYOffset', {
      configurable: true,
      get: () => 0,
    });
    window.dispatchEvent(new Event('scroll'));
    fixture.detectChanges();

    expect(header.classList.contains('shadow-none')).toBeTrue();
    expect(header.classList.contains('bg-base-300')).toBeTrue();
    expect(header.classList.contains('shadow-md')).toBeFalse();
    expect(header.classList.contains('bg-base-200')).toBeFalse();
  });

  it('should clear auth redirect local storage and redirect to unified OAuth authorize URL on login click', async () => {
    const button = fixture.nativeElement.querySelector(
      '[data-test-id="login-button"]',
    );
    button.click();

    await new Promise((resolve) => setTimeout(resolve, 20));

    const redirected = new URL(mockWindow.location.href);
    expect(redirected.origin + redirected.pathname).toEqual(
      `${environment.webApiEndpoint}/auth/v1/oauth/authorize`,
    );
    expect(redirected.searchParams.get('client_id')).toEqual(
      WEB_UI_OAUTH_CLIENT_ID,
    );
    expect(redirected.searchParams.get('prompt')).toEqual('select_account');
    expect(redirected.searchParams.get('code_challenge_method')).toEqual(
      'S256',
    );
    expect(mockWindow.sessionStorage.setItem).toHaveBeenCalledWith(
      OAUTH_STATE_STORAGE_KEY,
      jasmine.any(String),
    );
    expect(mockWindow.sessionStorage.setItem).toHaveBeenCalledWith(
      OAUTH_CODE_VERIFIER_STORAGE_KEY,
      jasmine.any(String),
    );
    expect(mockWindow.localStorage.removeItem).toHaveBeenCalledWith(
      'auth_redirect_path',
    );
  });
});
