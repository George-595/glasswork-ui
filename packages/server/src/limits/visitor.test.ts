import { describe, expect, it } from 'vitest';
import { visitorKey } from './index.ts';

describe('visitorKey', () => {
  it('counts one home (an IPv6 /64) as one visitor, however the address is written', () => {
    const home = visitorKey('2001:db8:1:2:3::9');
    expect(home).toBe('2001:0db8:0001:0002::/64');
    for (const same of ['2001:0DB8:1:2:ffff:1:2:3', '2001:db8:1:2::', '2001:db8:1:2::1%en0'])
      expect(visitorKey(same)).toBe(home);
  });

  it('keeps two homes apart, also where the groups would run together', () => {
    expect(visitorKey('2001:db8:1:2::9')).not.toBe(visitorKey('2001:db8:1:3::9'));
    expect(visitorKey('2001:db8:1:12::9')).not.toBe(visitorKey('2001:db8:11:2::9'));
  });

  it('counts an IPv4 address as itself, also in its IPv6 form', () => {
    for (const same of [
      '203.0.113.9',
      '::ffff:203.0.113.9',
      '::FFFF:cb00:7109',
      '64:ff9b::203.0.113.9',
    ])
      expect(visitorKey(same)).toBe('203.0.113.9');
    expect(visitorKey('::ffff:203.0.113.10')).toBe('203.0.113.10');
  });

  it('returns what is not an address unchanged', () => {
    for (const text of ['unknown', '', 'a:b', '1:2:3:4:5:6:7:8:9', '::ffff:999.1.1.1'])
      expect(visitorKey(text)).toBe(text);
  });
});
