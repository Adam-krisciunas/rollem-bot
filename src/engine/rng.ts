import { randomInt } from 'node:crypto';
import type { RandomSource } from './types.js';

/** Cryptographically strong, modulo-bias-free RNG backed by Node's crypto.randomInt. */
export const cryptoRng: RandomSource = {
  nextInt(min: number, max: number): number {
    if (min > max) {
      throw new RangeError(`Invalid random range: [${min}, ${max}]`);
    }
    if (min === max) {
      return min;
    }
    return randomInt(min, max + 1);
  },
};

/**
 * Deterministic sequence RNG for unit tests.
 * Cycles through the provided values (clamped to [min, max]).
 */
export function createSequenceRng(sequence: number[]): RandomSource {
  if (sequence.length === 0) {
    throw new Error('Sequence RNG requires at least one number');
  }
  let index = 0;
  return {
    nextInt(min: number, max: number): number {
      const value = sequence[index % sequence.length];
      index += 1;
      return Math.min(max, Math.max(min, value));
    },
  };
}

/** Deterministic Mulberry32 PRNG for reproducible seeded rolls. */
export function createSeededRng(seed: number): RandomSource {
  let state = seed >>> 0;
  return {
    nextInt(min: number, max: number): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      const frac = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      return min + Math.floor(frac * (max - min + 1));
    },
  };
}
