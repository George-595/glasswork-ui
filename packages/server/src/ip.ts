/* The bytes of an IP address, read from its text. No dependencies: the metadata fetch and the rate limits use it. */

/** The 4 bytes of a dotted IPv4 address, or null when it is not one. */
export const v4Bytes = (ip: string): number[] | null => {
  const p = ip.split('.');
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : Number.NaN));
  return n.every((x) => x >= 0 && x <= 255) ? n : null;
};

/** The 16 bytes of an IPv6 address (with an embedded dotted tail allowed), or null when it is not one. */
export function v6Bytes(ip: string): number[] | null {
  if (ip.includes('%')) return null; // a zone id names a local interface
  let text = ip;
  const dot = text.lastIndexOf(':');
  const tail = text.slice(dot + 1);
  if (tail.includes('.')) {
    const v4 = v4Bytes(tail);
    if (!v4) return null;
    const hex = (x: number, y: number) => ((x << 8) | y).toString(16);
    text = `${text.slice(0, dot + 1)}${hex(v4[0] ?? 0, v4[1] ?? 0)}:${hex(v4[2] ?? 0, v4[3] ?? 0)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string) => (s === '' ? [] : s.split(':'));
  const head = groups(halves[0] ?? '');
  const rest = halves.length === 2 ? groups(halves[1] ?? '') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const all = [...head, ...(halves.length === 2 ? Array(missing).fill('0') : []), ...rest];
  const out: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const n = Number.parseInt(g, 16);
    out.push(n >> 8, n & 0xff);
  }
  return out.length === 16 ? out : null;
}

/** `::ffff:a.b.c.d` is an IPv4 address written as an IPv6 one: its 4 bytes, or null for any other address. */
export const mappedV4 = (b: readonly number[]): number[] | null =>
  b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff ? b.slice(12) : null;
