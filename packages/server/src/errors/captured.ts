/* An error that has been captured once must not be captured again further out. An action that
   crashes is captured as source 'action' by whatever ran it (the REST route, the MCP door), and the
   same error then travels on to the router, which would capture it as 'http': two groups and two
   alerts for one crash. The first capturer marks the error; the router (`recordUnexpected`) skips
   a marked one. A WeakSet: nothing is kept alive, and a thrown string or number (not an object)
   cannot be marked, so it can still be captured twice (a rare case, accepted). */
const marked = new WeakSet<object>();

/** Notes that `err` has been handed to a capture. Safe for any value. */
export function markCaptured(err: unknown): void {
  if ((typeof err === 'object' && err !== null) || typeof err === 'function') marked.add(err);
}

/** Whether `err` has been handed to a capture already. */
export function wasCaptured(err: unknown): boolean {
  return (
    ((typeof err === 'object' && err !== null) || typeof err === 'function') && marked.has(err)
  );
}
