import { BrowserOpener, SystemBrowserOpener } from './browser.js';
import { Clock, SystemClock } from './clock.js';
import {
  LoopbackLoginOptions,
  PendingLogin,
  startLoopbackLogin
} from './loopbackLogin.js';

/** Tokens within this window of expiry are treated as expired. */
const EXPIRY_SKEW_MS = 30_000;

export interface ActiveSession {
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

export interface SessionStatus {
  readonly signedIn: boolean;
  readonly apiUrl: string;
  readonly expiresAt?: string;
  readonly remainingSeconds?: number;
  readonly pendingLoginUrl?: string;
}

export interface AlreadySignedInResult {
  readonly status: 'already_signed_in';
  readonly expiresAt: string;
  readonly remainingSeconds: number;
}

export interface SignInRequiredResult {
  readonly status: 'sign_in_required';
  readonly authorizeUrl: string;
  readonly browserOpened: boolean;
  readonly reusedPendingLogin: boolean;
}

export type BeginSignInResult = AlreadySignedInResult | SignInRequiredResult;

export interface SessionManagerOptions {
  readonly apiUrl: string;
  readonly openBrowser: boolean;
  readonly startLoginFn?: (
    options: LoopbackLoginOptions
  ) => Promise<PendingLogin>;
  readonly browserOpener?: BrowserOpener;
  readonly clock?: Clock;
}

/**
 * Holds the short-lived MCP access JWT strictly in memory (nothing written to
 * disk). When the token expires or the process exits, the user is signed out.
 */
export class SessionManager {
  private readonly apiUrl: string;
  private readonly shouldOpenBrowser: boolean;
  private readonly startLoginFn: (
    options: LoopbackLoginOptions
  ) => Promise<PendingLogin>;
  private readonly browserOpener: BrowserOpener;
  private readonly clock: Clock;

  private session: ActiveSession | null = null;
  private pendingLogin: PendingLogin | null = null;
  private lastLoginError: string | null = null;

  constructor(options: SessionManagerOptions) {
    this.apiUrl = options.apiUrl;
    this.shouldOpenBrowser = options.openBrowser;
    this.startLoginFn = options.startLoginFn ?? startLoopbackLogin;
    this.browserOpener = options.browserOpener ?? new SystemBrowserOpener();
    this.clock = options.clock ?? new SystemClock();
  }

  /** Returns a valid access token from memory, or null if signed out/expired. */
  getAccessToken(): string | null {
    if (!this.session) {
      return null;
    }

    if (this.session.expiresAtMs - EXPIRY_SKEW_MS <= this.clock.now()) {
      this.session = null;
      return null;
    }

    return this.session.accessToken;
  }

  /** Returns the current sign-in status without triggering a login. */
  getStatus(): SessionStatus {
    const token = this.getAccessToken();
    if (token && this.session) {
      const remainingSeconds = Math.max(
        0,
        Math.floor((this.session.expiresAtMs - this.clock.now()) / 1000)
      );
      return {
        signedIn: true,
        apiUrl: this.apiUrl,
        expiresAt: new Date(this.session.expiresAtMs).toISOString(),
        remainingSeconds
      };
    }

    return {
      signedIn: false,
      apiUrl: this.apiUrl,
      pendingLoginUrl: this.pendingLogin?.authorizeUrl
    };
  }

  /** Returns the last login failure message, if any. */
  getLastLoginError(): string | null {
    return this.lastLoginError;
  }

  /**
   * Starts a non-blocking loopback Google Sign-In flow (or reuses an existing
   * pending login) and returns immediately with the authorize URL.
   */
  async beginSignIn(): Promise<BeginSignInResult> {
    if (this.getAccessToken() && this.session) {
      return {
        status: 'already_signed_in',
        expiresAt: new Date(this.session.expiresAtMs).toISOString(),
        remainingSeconds: Math.max(
          0,
          Math.floor((this.session.expiresAtMs - this.clock.now()) / 1000)
        )
      };
    }

    if (this.pendingLogin) {
      return {
        status: 'sign_in_required',
        authorizeUrl: this.pendingLogin.authorizeUrl,
        browserOpened: false,
        reusedPendingLogin: true
      };
    }

    this.lastLoginError = null;
    const pending = await this.startLoginFn({ apiUrl: this.apiUrl });
    this.pendingLogin = pending;

    pending.completion.then(
      (tokens) => {
        if (this.pendingLogin === pending) {
          this.pendingLogin = null;
        }
        this.lastLoginError = null;
        this.session = {
          accessToken: tokens.access_token,
          expiresAtMs: this.clock.now() + tokens.expires_in * 1000
        };
      },
      (error: Error) => {
        if (this.pendingLogin === pending) {
          this.pendingLogin = null;
        }
        this.lastLoginError = error.message;
      }
    );

    const browserOpened = this.shouldOpenBrowser
      ? this.browserOpener.open(pending.authorizeUrl)
      : false;

    return {
      status: 'sign_in_required',
      authorizeUrl: pending.authorizeUrl,
      browserOpened,
      reusedPendingLogin: false
    };
  }

  /** Clears the in-memory access token (e.g. after a 401/403 from Web API). */
  clearSession(): void {
    this.session = null;
  }

  /** Clears the in-memory session and cancels any active login listener. */
  signOut(): void {
    this.session = null;
    this.lastLoginError = null;
    if (this.pendingLogin) {
      const pending = this.pendingLogin;
      this.pendingLogin = null;
      pending.cancel();
    }
  }
}
