import { Component, inject, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { filter, map, Subscription } from 'rxjs';

import { WINDOW } from '../../app.tokens';
import {
  getSafeRedirectPath,
  OAUTH_CODE_VERIFIER_STORAGE_KEY,
  OAUTH_STATE_STORAGE_KEY,
  WEB_UI_OAUTH_CALLBACK_PATH,
} from '../oauth-state';
import { authActions, authState } from '../store';

@Component({
  selector: 'app-callback-page',
  imports: [],
  templateUrl: './callback-page.component.html',
})
export class CallbackPageComponent implements OnInit, OnDestroy {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly store = inject(Store);
  private readonly window = inject(WINDOW);

  private readonly subscription = new Subscription();

  readonly codeAndState$ = this.route.queryParamMap.pipe(
    map((params) => ({
      code: params.get('code'),
      state: params.get('state'),
    })),
  );

  ngOnInit(): void {
    this.subscription.add(
      this.codeAndState$.subscribe(({ code, state }) => {
        const expectedState = this.window.sessionStorage.getItem(
          OAUTH_STATE_STORAGE_KEY,
        );
        const codeVerifier = this.window.sessionStorage.getItem(
          OAUTH_CODE_VERIFIER_STORAGE_KEY,
        );
        this.window.sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
        this.window.sessionStorage.removeItem(OAUTH_CODE_VERIFIER_STORAGE_KEY);

        if (
          !code ||
          !expectedState ||
          !state ||
          state !== expectedState ||
          !codeVerifier
        ) {
          console.error(
            'OAuth state mismatch, missing code verifier, or missing authorization code',
          );
          this.router.navigate(['/'], { replaceUrl: true });
          return;
        }

        const redirectUri = `${this.window.location.origin}${WEB_UI_OAUTH_CALLBACK_PATH}`;
        this.store.dispatch(
          authActions.loadAuth({ code, codeVerifier, redirectUri }),
        );
      }),
    );

    this.subscription.add(
      this.store
        .select(authState.selectAuthToken)
        .pipe(filter((accessToken) => accessToken.length > 0))
        .subscribe(() => {
          const rawRedirectPath =
            this.window.localStorage.getItem('auth_redirect_path');
          this.window.localStorage.removeItem('auth_redirect_path');
          const redirectPath = getSafeRedirectPath(rawRedirectPath);

          this.router.navigate([redirectPath], { replaceUrl: true });
        }),
    );
  }

  ngOnDestroy(): void {
    this.subscription.unsubscribe();
  }
}
