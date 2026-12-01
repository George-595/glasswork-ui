import { useSyncExternalStore } from 'react';

/* mood — a guess, made on the device, that the reader is getting frustrated.

   Opt-in only. Nothing here runs until a component asks for it (BorderBeam's `sense` prop, or
   useReaderMood(true)), and no app turns it on by default. It never looks at a camera, a microphone
   or the words on the page, stores nothing and sends nothing: it counts three kinds of event in
   memory and forgets them after a few seconds.

     - rage clicks: RAGE_CLICKS presses within RAGE_MS, all within RAGE_PX of the first;
     - back and forth: REVERSALS changes of scroll direction (each leg over REVERSAL_PX) within
       REVERSAL_MS, or NAV_HOPS history steps (back, forward, hash) within NAV_MS: hunting;
     - repeated errors: ERRORS failures within ERROR_MS. A failure is a form field refusing its
       value (the `invalid` event), an uncaught error on the page, or a call to reportStrain()
       (an app's failed request, a rejected action).

   Any one of them makes the mood `strained` for CALM_MS after the last such event; then it
   goes back to `steady` by itself. What a component does with it is up to the component:
   BorderBeam slows down, dims and drops to a quieter colour, so a working state stops
   shouting at someone who is already annoyed. */
export type ReaderMood = 'steady' | 'strained';

export const RAGE_CLICKS = 3;
export const RAGE_MS = 700;
export const RAGE_PX = 32;
export const REVERSALS = 6;
export const REVERSAL_MS = 2500;
export const REVERSAL_PX = 40;
export const NAV_HOPS = 3;
export const NAV_MS = 5000;
export const ERRORS = 2;
export const ERROR_MS = 10000;
export const CALM_MS = 10000;

export interface MoodDetector {
  /** A press at (x, y), at time t (ms). */
  press(x: number, y: number, t: number): void;
  /** The page scrolled to `y` at time t. */
  scroll(y: number, t: number): void;
  /** A history step (back, forward, hash change) at time t. */
  hop(t: number): void;
  /** Something failed at time t. */
  error(t: number): void;
  /** The mood at time t. */
  mood(t: number): ReaderMood;
  /** When the current strain wears off (ms), or 0 when steady. */
  calmAt(): number;
}

/** The pure counting part: feed it events with their times, ask it the mood. No DOM, no clock. */
export function createMoodDetector(): MoodDetector {
  let presses: { x: number; y: number; t: number }[] = [];
  let reversals: number[] = [];
  let hops: number[] = [];
  let errors: number[] = [];
  let lastY: number | null = null;
  let legStart = 0;
  let direction = 0;
  let strainedUntil = 0;

  const strain = (t: number) => {
    strainedUntil = Math.max(strainedUntil, t + CALM_MS);
  };
  const recent = (list: number[], t: number, ms: number) => list.filter((at) => t - at <= ms);

  return {
    press(x, y, t) {
      presses = presses.filter((p) => t - p.t <= RAGE_MS);
      const first = presses[0];
      if (first && Math.hypot(x - first.x, y - first.y) > RAGE_PX) presses = [];
      presses.push({ x, y, t });
      if (presses.length >= RAGE_CLICKS) {
        strain(t);
        presses = [];
      }
    },
    scroll(y, t) {
      if (lastY === null) {
        lastY = y;
        legStart = y;
        return;
      }
      const turnAt = lastY;
      const step = Math.sign(y - turnAt);
      lastY = y;
      if (step === 0) return;
      if (direction === 0) direction = step;
      if (step === direction) return;
      // a turn counts only if the leg before it was a real move, not a trackpad wobble
      if (Math.abs(turnAt - legStart) >= REVERSAL_PX) {
        reversals = recent(reversals, t, REVERSAL_MS);
        reversals.push(t);
      }
      direction = step;
      legStart = turnAt;
      if (reversals.length >= REVERSALS) {
        strain(t);
        reversals = [];
      }
    },
    hop(t) {
      hops = recent(hops, t, NAV_MS);
      hops.push(t);
      if (hops.length >= NAV_HOPS) {
        strain(t);
        hops = [];
      }
    },
    error(t) {
      errors = recent(errors, t, ERROR_MS);
      errors.push(t);
      if (errors.length >= ERRORS) {
        strain(t);
        errors = [];
      }
    },
    mood(t) {
      return t < strainedUntil ? 'strained' : 'steady';
    },
    calmAt() {
      return strainedUntil;
    },
  };
}

/* ---- The page's one shared sensor ---------------------------------------------------------
   Listeners go on the window only while at least one component is subscribed, and come off
   when the last one leaves. All are passive. */

let detector = createMoodDetector();
let current: ReaderMood = 'steady';
let calmTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
let detach: (() => void) | null = null;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function settle() {
  const next = detector.mood(now());
  if (calmTimer) clearTimeout(calmTimer);
  calmTimer = undefined;
  if (next === 'strained') {
    calmTimer = setTimeout(settle, Math.max(0, detector.calmAt() - now()) + 16);
  }
  if (next !== current) {
    current = next;
    for (const fn of listeners) fn();
  }
}

function attach(): () => void {
  if (typeof window === 'undefined') return () => {};
  let scrollFrame = 0;
  const onPress = (e: PointerEvent) => {
    detector.press(e.clientX, e.clientY, now());
    settle();
  };
  const onScroll = () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      detector.scroll(window.scrollY, now());
      settle();
    });
  };
  const onHop = () => {
    detector.hop(now());
    settle();
  };
  const onError = () => {
    detector.error(now());
    settle();
  };
  const opts = { capture: true, passive: true } as const;
  window.addEventListener('pointerdown', onPress, opts);
  window.addEventListener('scroll', onScroll, opts);
  window.addEventListener('popstate', onHop);
  window.addEventListener('hashchange', onHop);
  window.addEventListener('invalid', onError, true);
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onError);
  return () => {
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    window.removeEventListener('pointerdown', onPress, opts);
    window.removeEventListener('scroll', onScroll, opts);
    window.removeEventListener('popstate', onHop);
    window.removeEventListener('hashchange', onHop);
    window.removeEventListener('invalid', onError, true);
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onError);
  };
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!detach) detach = attach();
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0 && detach) {
      detach();
      detach = null;
    }
  };
}

const off = () => () => {};
const snapshot = () => current;
const steady = (): ReaderMood => 'steady';

/** The reader's mood, sensed on this device. `enabled` false (the default) attaches nothing and
    always answers `steady`. */
export function useReaderMood(enabled = false): ReaderMood {
  return useSyncExternalStore(enabled ? subscribe : off, enabled ? snapshot : steady, steady);
}

/** Tell the sensor something failed (a request, an action the reader tried). Counts as one
    error; does nothing while no component is sensing. */
export function reportStrain(): void {
  if (!detach) return;
  detector.error(now());
  settle();
}

/** Test seam: forget every count and go back to steady. */
export function resetMood(): void {
  detector = createMoodDetector();
  if (calmTimer) clearTimeout(calmTimer);
  calmTimer = undefined;
  current = 'steady';
  for (const fn of listeners) fn();
}
