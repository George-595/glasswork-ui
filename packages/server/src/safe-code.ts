/* What an error's `code` may carry outward (an `error.type`, an alert's error type, a span of a
   query): the shape of a driver or system code (`23505`, `ECONNREFUSED`, `ER_DUP_ENTRY`,
   `SQLITE_CONSTRAINT`), never free text and never a name. Upper case, digits and `_` only, so a
   code that happens to hold a person's name or an address (`ada.smith`) is dropped. */
const SAFE_CODE = /^[A-Z0-9_]{2,40}$/;

/** The code as text when it is safe to send outward, else undefined. */
export function safeCode(code: unknown): string | undefined {
  if (typeof code !== 'string' && typeof code !== 'number') return undefined;
  const text = String(code);
  return SAFE_CODE.test(text) ? text : undefined;
}
