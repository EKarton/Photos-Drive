import { describe, expect, it, vi } from 'vitest';
import { SystemClock } from '../../src/auth/clock.js';

describe('SystemClock', () => {
  it('returns the current epoch time from Date.now()', () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_123_456);
    const clock = new SystemClock();

    expect(clock.now()).toBe(1_700_000_123_456);
    spy.mockRestore();
  });
});
