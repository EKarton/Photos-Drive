import { describe, expect, it } from 'vitest';
import {
  computeCodeChallenge,
  generateCodeVerifier,
  generateState,
  safeEqual
} from '../../src/auth/pkce.js';

describe('pkce helpers', () => {
  it('generates RFC 7636 compatible verifiers, S256 challenges, and states', () => {
    const verifier = generateCodeVerifier();
    const challenge = computeCodeChallenge(verifier);
    const state = generateState();

    expect(verifier).toMatch(/^[\w-]{43}$/);
    expect(challenge).toMatch(/^[\w-]{43}$/);
    expect(challenge).not.toBe(verifier);
    expect(state).toMatch(/^[\w-]{32}$/);
  });

  it('compares strings in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
