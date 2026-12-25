import { createAction, props } from '@ngrx/store';

/** An action that loads the saved theme from local storage. */
export const loadSavedTheme = createAction('[Theme] Load saved theme');

/** An action that initializes the theme on app load without persisting to storage. */
export const initializeTheme = createAction(
  '[Theme] Initialize theme',
  props<{ isDark: boolean }>(),
);

/** An action that changes the theme to the next theme. */
export const toggleTheme = createAction('[Theme] Toggle theme');

/** An action that changes the theme to a set theme. */
export const setTheme = createAction(
  '[Theme] Set theme',
  props<{ isDark: boolean }>(),
);
