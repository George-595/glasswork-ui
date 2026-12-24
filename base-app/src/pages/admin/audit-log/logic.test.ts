import { describe, expect, it } from 'vitest';
import { AUDIT_RANGE_PRESETS, dayKey, inDayRange } from './logic';

describe('dayKey', () => {
  it('uses the UK calendar day, so 23:30 UTC in summer is already tomorrow', () => {
    expect(dayKey('2026-07-01T23:30:00Z')).toBe('2026-07-02');
    expect(dayKey('2026-12-01T23:30:00Z')).toBe('2026-12-01');
  });
});

describe('the date-range picker helpers', () => {
  it('quick ranges end today and count it (UK days, across the clock change)', () => {
    const range = (id: string, today: string) =>
      AUDIT_RANGE_PRESETS.find((p) => p.id === id)?.range(today);
    expect(range('today', '2026-10-10')).toEqual({ from: '2026-10-10', to: '2026-10-10' });
    expect(range('last-7', '2026-10-10')).toEqual({ from: '2026-10-04', to: '2026-10-10' });
    expect(range('last-30', '2026-10-10')).toEqual({ from: '2026-09-11', to: '2026-10-10' });
    // BST ended on 25 Oct 2026
    expect(range('last-7', '2026-10-27')).toEqual({ from: '2026-10-21', to: '2026-10-27' });
  });
  it('inDayRange compares the UK day, inclusive; an empty range keeps everything', () => {
    const r = { from: '2026-10-09', to: '2026-10-10' };
    expect(inDayRange('2026-10-09T00:30:00+01:00', r)).toBe(true);
    // 23:30 UTC on the 10th is 00:30 BST on the 11th
    expect(inDayRange('2026-10-10T23:30:00Z', r)).toBe(false);
    expect(inDayRange('2026-10-08T22:59:00Z', r)).toBe(false);
    expect(inDayRange('2026-08-01T10:00:00Z', { from: null, to: null })).toBe(true);
    expect(inDayRange('2026-08-01T10:00:00Z', { from: '2026-09-01', to: null })).toBe(false);
  });
});
