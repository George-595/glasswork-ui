// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { watchThemeSwitch } from '../src/theme/themeSwitch';

describe('watchThemeSwitch on a server', () => {
  it('does nothing where there is no document', () => {
    expect(typeof document).toBe('undefined');
    expect(() => watchThemeSwitch()).not.toThrow();
  });
});
