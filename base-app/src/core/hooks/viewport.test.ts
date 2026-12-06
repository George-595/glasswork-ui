import { describe, expect, it } from 'vitest';
import { matchesWidth, widthFromCookie } from './viewport';

describe('widthFromCookie', () => {
  it('reads the ui-width cookie among others', () => {
    expect(widthFromCookie('a=1; ui-width=1440; ui-theme=system.glass.tide.dark')).toBe(1440);
  });
  it('ignores a missing, odd or absurd width', () => {
    expect(widthFromCookie(undefined)).toBeUndefined();
    expect(widthFromCookie('ui-theme=x')).toBeUndefined();
    expect(widthFromCookie('ui-width=wide')).toBeUndefined();
    expect(widthFromCookie('ui-width=5')).toBeUndefined();
  });
});

describe('matchesWidth', () => {
  it('answers single min-width and max-width queries', () => {
    expect(matchesWidth('(min-width: 768px)', 1440)).toBe(true);
    expect(matchesWidth('(min-width: 768px)', 390)).toBe(false);
    expect(matchesWidth('(max-width: 640px)', 390)).toBe(true);
  });
  it('treats any other query as not matching', () => {
    expect(matchesWidth('(prefers-color-scheme: dark)', 1440)).toBe(false);
  });
});
