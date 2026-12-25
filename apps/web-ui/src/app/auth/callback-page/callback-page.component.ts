import { Component, inject, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { filter, map, Subscription } from 'rxjs';

import { WINDOW } from '../../app.tokens';
import { getSafeRedirectPath } from '../oauth-state';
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
        const expectedState = this.window.sessionStorage.getItem('oauth_state');
        this.window.sessionStorage.removeItem('oauth_state');

        if (!code || !expectedState || !state || state !== expectedState) {
          console.error('OAuth state mismatch or missing authorization code');
          this.router.navigate(['/'], { replaceUrl: true });
          return;
        }

        this.store.dispatch(authActions.loadAuth({ code }));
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
