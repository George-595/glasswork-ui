/* A secret that rides in a path or a query must not reach the log: the invitation token in
   GET /api/auth/invite/<token> is the whole credential, and a query can carry a session or a
   signed link. Every log line that names a request target goes through this first.

   Pass the pathname, or the pathname with its query. By default a query is dropped. An app that
   wants some of it in the log names the path and the keys (`LogQueryRule`); only those keys, with
   a short plain value, are shown, and every other pair is `[redacted]`. */

/** Query keys worth logging on matching paths (width, quality, page…), never a credential. */
export interface LogQueryRule {
  readonly path: RegExp;
  readonly keys: readonly string[];
}

const SAFE_VALUE = /^[A-Za-z0-9.]{0,8}$/;

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** Pairs are split on `&` and `;`, and each is decoded BEFORE it is split at `=`, so an encoded
    name (`%73ession`) or an encoded separator (`session%3DSECRET`) is still the name it spells. */
function loggableQuery(query: string, keys: ReadonlySet<string>): string {
  return query
    .split(/[&;]/)
    .filter((pair) => pair !== '')
    .map((pair) => {
      const decoded = decode(pair);
      const eq = decoded.indexOf('=');
      const key = (eq < 0 ? decoded : decoded.slice(0, eq)).toLowerCase();
      const value = eq < 0 ? '' : decoded.slice(eq + 1);
      if (eq >= 0 && keys.has(key) && SAFE_VALUE.test(value)) return `${key}=${value}`;
      return eq >= 0 && /^[a-z_]{1,16}$/.test(key) && !keys.has(key)
        ? `${key}=[redacted]`
        : '[redacted]';
    })
    .join('&');
}

export function loggablePath(target: string, rules: readonly LogQueryRule[] = []): string {
  const cut = target.indexOf('?');
  const path = (cut < 0 ? target : target.slice(0, cut)).replace(
    /^(\/api\/auth\/invite\/).+$/,
    '$1[redacted]',
  );
  if (cut < 0) return path;
  const rule = rules.find((r) => r.path.test(path));
  if (!rule) return path;
  const query = loggableQuery(
    target.slice(cut + 1),
    new Set(rule.keys.map((k) => k.toLowerCase())),
  );
  return query === '' ? path : `${path}?${query}`;
}
