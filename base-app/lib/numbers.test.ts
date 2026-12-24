import { describe, expect, it } from 'vitest';
import { sum } from './numbers.ts';

describe('sum', () => {
  it('adds the numbers up', () => {
    expect(sum([1, 2, 3])).toBe(6);
  });

  it('returns 0 for an empty list', () => {
    expect(sum([])).toBe(0);
  });
});
