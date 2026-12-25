import { inject, Injectable } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { concatLatestFrom } from '@ngrx/operators';
import { Store } from '@ngrx/store';
import { map, tap } from 'rxjs/operators';

import { WINDOW } from '../../app.tokens';
import * as themeActions from './theme.actions';
import { selectIsDarkMode } from './theme.state';

@Injectable()
export class ThemeEffects {
  private readonly actions$ = inject(Actions);
  private readonly store = inject(Store);
  private readonly window = inject(WINDOW);

  loadSavedTheme$ = createEffect(() => {
    return this.actions$.pipe(
      ofType(themeActions.loadSavedTheme),
      map(() => {
        const savedTheme = this.window.localStorage.getItem('theme');
        if (savedTheme === 'dark' || savedTheme === 'light') {
          return themeActions.initializeTheme({
            isDark: savedTheme === 'dark',
          });
        }

        const prefersDark = this.window.matchMedia(
          '(prefers-color-scheme: dark)',
        ).matches;
        return themeActions.initializeTheme({ isDark: prefersDark });
      }),
    );
  });

  applyTheme$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(
          themeActions.initializeTheme,
          themeActions.setTheme,
          themeActions.toggleTheme,
        ),
        concatLatestFrom(() => this.store.select(selectIsDarkMode)),
        tap(([, isDark]) => {
          const theme = isDark ? 'dark' : 'light';
          this.window.document.documentElement.setAttribute(
            'data-theme',
            theme,
          );
          this.window.document.documentElement.setAttribute('class', theme);
        }),
      );
    },
    { dispatch: false },
  );

  persistTheme$ = createEffect(
    () => {
      return this.actions$.pipe(
        ofType(themeActions.setTheme, themeActions.toggleTheme),
        concatLatestFrom(() => this.store.select(selectIsDarkMode)),
        tap(([, isDark]) => {
          this.window.localStorage.setItem('theme', isDark ? 'dark' : 'light');
        }),
      );
    },
    { dispatch: false },
  );
}
