import { DEFAULT_NUM_FORKS, parseNumForks } from '../../src/utils/numForks';

describe('parseNumForks', () => {
  it('defaults to 1 when NUM_FORKS is unset or empty', () => {
    expect(parseNumForks(undefined)).toBe(DEFAULT_NUM_FORKS);
    expect(parseNumForks('')).toBe(DEFAULT_NUM_FORKS);
  });

  it('parses valid positive integer values', () => {
    expect(parseNumForks('1')).toBe(1);
    expect(parseNumForks('2')).toBe(2);
    expect(parseNumForks('4')).toBe(4);
  });

  it('falls back to default for invalid, zero, negative, or non-integer values', () => {
    expect(parseNumForks('0')).toBe(DEFAULT_NUM_FORKS);
    expect(parseNumForks('-2')).toBe(DEFAULT_NUM_FORKS);
    expect(parseNumForks('1.5')).toBe(DEFAULT_NUM_FORKS);
    expect(parseNumForks('abc')).toBe(DEFAULT_NUM_FORKS);
  });
});
