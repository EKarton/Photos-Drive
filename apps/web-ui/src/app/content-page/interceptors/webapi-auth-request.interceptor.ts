import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, from, ignoreElements, throwError } from 'rxjs';

import { environment } from '../../../environments/environment';
import { WINDOW } from '../../app.tokens';
import { startOAuthLogin } from '../../auth/oauth-state';

/**
 * An Angular request interceptor that automatically redirects the user to the
 * unified OAuth 2.1 login endpoint whenever the Web API returns a 401.
 */
export const webApiAuthRequestInterceptor: HttpInterceptorFn = (req, next) => {
  const window: Window = inject(WINDOW);

  return next(req).pipe(
    catchError((error: HttpErrorResponse) => {
      if (req.url.startsWith(environment.webApiEndpoint)) {
        if (error.status == 401) {
          window.localStorage.setItem(
            'auth_redirect_path',
            window.location.pathname,
          );
          return from(startOAuthLogin(window, environment.webApiEndpoint)).pipe(
            ignoreElements(),
          );
        }
      }

      return throwError(() => error);
    }),
  );
};
