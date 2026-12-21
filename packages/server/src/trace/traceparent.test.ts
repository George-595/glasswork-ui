import { describe, expect, it } from 'vitest';
import { formatTraceparent, parseTraceparent } from './traceparent.ts';

const TID = '4bf92f3577b34da6a3ce929d0e0e4736';
const SID = '00f067aa0ba902b7';

describe('traceparent', () => {
  it('parses a valid header as remote and round-trips', () => {
    const c = parseTraceparent(`00-${TID}-${SID}-01`);
    expect(c).toEqual({ traceId: TID, spanId: SID, sampled: true, isRemote: true });
    expect(formatTraceparent(c!)).toBe(`00-${TID}-${SID}-01`);
    expect(parseTraceparent(`00-${TID}-${SID}-00`)?.sampled).toBe(false);
    expect(formatTraceparent({ traceId: TID, spanId: SID, sampled: false })).toBe(
      `00-${TID}-${SID}-00`,
    );
  });
  it('refuses a wrong version, upper case, zero ids and odd input', () => {
    expect(parseTraceparent(`01-${TID}-${SID}-01`)).toBeNull();
    expect(parseTraceparent(`ff-${TID}-${SID}-01`)).toBeNull();
    expect(parseTraceparent(`00-${TID.toUpperCase()}-${SID}-01`)).toBeNull();
    expect(parseTraceparent(`00-${'0'.repeat(32)}-${SID}-01`)).toBeNull();
    expect(parseTraceparent(`00-${TID}-${'0'.repeat(16)}-01`)).toBeNull();
    expect(parseTraceparent(`00-${TID}-${SID}-01-extra`)).toBeNull();
    expect(parseTraceparent(`00-${TID}-${SID}-01${'a'.repeat(5000)}`)).toBeNull();
    expect(parseTraceparent('')).toBeNull();
    expect(parseTraceparent(undefined)).toBeNull();
    expect(parseTraceparent(42)).toBeNull();
  });
});
