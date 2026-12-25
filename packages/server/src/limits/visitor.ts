import { mappedV4, v6Bytes } from '../ip.ts';

const NAT64 = [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0];

/** Who a per-address limit counts. One home or phone holds at least one block of IPv6 addresses (a /64) and
    can use a new one for every request, so a block counts as one visitor. An IPv4 address counts as itself, also
    when it is written as IPv6 (`::ffff:192.0.2.1`, or NAT64's `64:ff9b::192.0.2.1`), and so does anything that is
    not an address.

    A key for limits only: record the address itself in the audit log and the session list. */
export function visitorKey(address: string): string {
  if (!address.includes(':')) return address;
  const bytes = v6Bytes(address.replace(/%.*$/, ''));
  if (!bytes) return address;
  const v4 = NAT64.every((b, i) => bytes[i] === b) ? bytes.slice(12) : mappedV4(bytes);
  if (v4) return v4.join('.');
  const block = bytes.slice(0, 8).map((b) => b.toString(16).padStart(2, '0'));
  return `${block.join('').replace(/.{4}(?=.)/g, '$&:')}::/64`;
}
