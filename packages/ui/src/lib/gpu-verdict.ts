/* What sea glass last fell back to in this browser, remembered for a day. It sits below both of the
   things that read it: the stage itself (seaglass/perf.ts judges the frames) and the low-power
   switch every costly effect reads (effects/lowPower.ts). */
export type SeaGlassVerdict = 'live' | 'still' | 'flat';

const STORE_KEY = 'ui:seaglass:verdict';
const REMEMBER_MS = 24 * 60 * 60 * 1000;

/** A fallback this browser fell to within the last day, if any. */
export function rememberedVerdict(now = Date.now()): Exclude<SeaGlassVerdict, 'live'> | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { verdict?: unknown; at?: unknown };
    if (typeof saved.at !== 'number' || now - saved.at > REMEMBER_MS) return null;
    return saved.verdict === 'still' || saved.verdict === 'flat' ? saved.verdict : null;
  } catch {
    return null;
  }
}

export function rememberVerdict(verdict: Exclude<SeaGlassVerdict, 'live'>, now = Date.now()): void {
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify({ verdict, at: now }));
  } catch {
    /* private mode or blocked storage: the probe simply runs again next time */
  }
}

export function forgetVerdict(): void {
  try {
    globalThis.localStorage?.removeItem(STORE_KEY);
  } catch {
    /* nothing to forget */
  }
}
