import { TestBed } from '@angular/core/testing';
import { Actions } from '@ngrx/effects';
import { provideMockActions } from '@ngrx/effects/testing';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';

import { WINDOW } from '../../../app.tokens';
import * as themeActions from '../theme.actions';
import { ThemeEffects } from '../theme.effects';

describe('ThemeEffects', () => {
  let actions$: Actions;
  let effects: ThemeEffects;
  let store: jasmine.SpyObj<Store>;
  let mockWindow: {
    localStorage: {
      getItem: jasmine.Spy;
      setItem: jasmine.Spy;
    };
    matchMedia: jasmine.Spy;
    document: {
      documentElement: {
        setAttribute: jasmine.Spy;
      };
    };
  };

  beforeEach(() => {
    const storeSpy = jasmine.createSpyObj('Store', ['select']);
    mockWindow = {
      localStorage: {
        getItem: jasmine.createSpy('getItem').and.returnValue(null),
        setItem: jasmine.createSpy('setItem'),
      },
      matchMedia: jasmine
        .createSpy('matchMedia')
        .and.returnValue({ matches: false }),
      document: {
        documentElement: {
          setAttribute: jasmine.createSpy('setAttribute'),
        },
      },
    };

    TestBed.configureTestingModule({
      providers: [
        ThemeEffects,
        provideMockActions(() => actions$),
        { provide: Store, useValue: storeSpy },
        { provide: WINDOW, useValue: mockWindow },
      ],
    });

    effects = TestBed.inject(ThemeEffects);
    store = TestBed.inject(Store) as jasmine.SpyObj<Store>;
  });

  describe('loadSavedTheme$', () => {
    it('should load saved "dark" theme from localStorage regardless of prefers-color-scheme', (done) => {
      mockWindow.localStorage.getItem.and.returnValue('dark');
      mockWindow.matchMedia.and.returnValue({ matches: false });
      const action = themeActions.loadSavedTheme();
      const expectedAction = themeActions.initializeTheme({ isDark: true });

      actions$ = of(action);

      effects.loadSavedTheme$.subscribe((resultAction) => {
        expect(resultAction).toEqual(expectedAction);
        expect(mockWindow.matchMedia).not.toHaveBeenCalled();
        done();
      });
    });

    it('should load saved "light" theme from localStorage regardless of prefers-color-scheme', (done) => {
      mockWindow.localStorage.getItem.and.returnValue('light');
      mockWindow.matchMedia.and.returnValue({ matches: true });
      const action = themeActions.loadSavedTheme();
      const expectedAction = themeActions.initializeTheme({ isDark: false });

      actions$ = of(action);

      effects.loadSavedTheme$.subscribe((resultAction) => {
        expect(resultAction).toEqual(expectedAction);
        expect(mockWindow.matchMedia).not.toHaveBeenCalled();
        done();
      });
    });

    it('should fall back to dark mode when localStorage is unset and prefers-color-scheme is dark', (done) => {
      mockWindow.localStorage.getItem.and.returnValue(null);
      mockWindow.matchMedia.and.returnValue({ matches: true });
      const action = themeActions.loadSavedTheme();
      const expectedAction = themeActions.initializeTheme({ isDark: true });

      actions$ = of(action);

      effects.loadSavedTheme$.subscribe((resultAction) => {
        expect(mockWindow.matchMedia).toHaveBeenCalledWith(
          '(prefers-color-scheme: dark)',
        );
        expect(resultAction).toEqual(expectedAction);
        done();
      });
    });

    it('should fall back to light mode when localStorage is unset and prefers-color-scheme is light', (done) => {
      mockWindow.localStorage.getItem.and.returnValue(null);
      mockWindow.matchMedia.and.returnValue({ matches: false });
      const action = themeActions.loadSavedTheme();
      const expectedAction = themeActions.initializeTheme({ isDark: false });

      actions$ = of(action);

      effects.loadSavedTheme$.subscribe((resultAction) => {
        expect(mockWindow.matchMedia).toHaveBeenCalledWith(
          '(prefers-color-scheme: dark)',
        );
        expect(resultAction).toEqual(expectedAction);
        done();
      });
    });
  });

  describe('applyTheme$', () => {
    it('should set dark theme attributes on documentElement when isDark is true', (done) => {
      const action = themeActions.initializeTheme({ isDark: true });
      actions$ = of(action);
      store.select.and.returnValue(of(true));

      effects.applyTheme$.subscribe(() => {
        expect(
          mockWindow.document.documentElement.setAttribute,
        ).toHaveBeenCalledWith('data-theme', 'dark');
        expect(
          mockWindow.document.documentElement.setAttribute,
        ).toHaveBeenCalledWith('class', 'dark');
        expect(mockWindow.localStorage.setItem).not.toHaveBeenCalled();
        done();
      });
    });

    it('should set light theme attributes on documentElement when isDark is false', (done) => {
      const action = themeActions.toggleTheme();
      actions$ = of(action);
      store.select.and.returnValue(of(false));

      effects.applyTheme$.subscribe(() => {
        expect(
          mockWindow.document.documentElement.setAttribute,
        ).toHaveBeenCalledWith('data-theme', 'light');
        expect(
          mockWindow.document.documentElement.setAttribute,
        ).toHaveBeenCalledWith('class', 'light');
        done();
      });
    });
  });

  describe('persistTheme$', () => {
    it('should persist "dark" in localStorage when setTheme sets dark mode', (done) => {
      const action = themeActions.setTheme({ isDark: true });
      actions$ = of(action);
      store.select.and.returnValue(of(true));

      effects.persistTheme$.subscribe(() => {
        expect(mockWindow.localStorage.setItem).toHaveBeenCalledWith(
          'theme',
          'dark',
        );
        done();
      });
    });

    it('should persist "light" in localStorage when toggleTheme switches to light mode', (done) => {
      const action = themeActions.toggleTheme();
      actions$ = of(action);
      store.select.and.returnValue(of(false));

      effects.persistTheme$.subscribe(() => {
        expect(mockWindow.localStorage.setItem).toHaveBeenCalledWith(
          'theme',
          'light',
        );
        done();
      });
    });
  });
});
