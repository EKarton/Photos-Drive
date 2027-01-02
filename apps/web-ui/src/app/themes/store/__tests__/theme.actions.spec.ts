import { initializeTheme, loadSavedTheme, toggleTheme } from '../theme.actions';

describe('Theme Actions', () => {
  it('should create an action to load saved theme', () => {
    const action = loadSavedTheme();

    expect(action.type).toBe('[Theme] Load saved theme');
  });

  it('should create an action to initialize theme', () => {
    const isDark = true;

    const action = initializeTheme({ isDark });

    expect(action.type).toBe('[Theme] Initialize theme');
    expect(action.isDark).toBe(isDark);
  });

  it('should create an action to toggle theme', () => {
    const action = toggleTheme();

    expect(action.type).toBe('[Theme] Toggle theme');
  });
});
