import { useSyncExternalStore } from 'react';

/* lowPower — the kit's one "this device cannot afford the expensive effects" signal.

   Every costly effect (the animated glass backdrop, SVG refraction, the generate reveal, the
   sea glass loop, the sheet and dialog blurs) reads this one switch instead of guessing for
   itself, so a phone gets the cheap path from the first frame. It is true when any of these
   hold:

     - the primary pointer is coarse (a phone or a tablet);
     - navigator.deviceMemory <= 4, or navigator.hardwareConcurrency <= 6;
     - the reader asked for Save-Data;
     - prefers-reduced-motion, or prefers-reduced-transparency.

   A slow load or a remembered sea glass fallback never counts: one bad moment must not strip
   effects from the next day's pages.

   It sets <html data-power="low"> (AppRoot does) so CSS can follow it, and an app can force it
   either way: <AppRoot power="low">. The server, and hydration, see `false`.

   The device facts that cannot change in a session (memory, cores, Save-Data) are read once;
   the media queries are read live. */
export type PowerPreference = 'auto' | 'low' | 'normal';

const COARSE = '(pointer: coarse)';
const MOTION = '(prefers-reduced-motion: reduce)';
const TRANSPARENCY = '(prefers-reduced-transparency: reduce)';
const QUERIES = [COARSE, MOTION, TRANSPARENCY] as const;

export interface PowerSignals {
  coarsePointer: boolean;
  lowMemory: boolean;
  fewCores: boolean;
  saveData: boolean;
  reducedMotion: boolean;
  reducedTransparency: boolean;
}

let preference: PowerPreference = 'auto';
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};

function query(media: string): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(media).matches;
  } catch {
    return false;
  }
}

/** What cannot change while the page is open, read on first use. */
let fixed: Pick<PowerSignals, 'lowMemory' | 'fewCores' | 'saveData'> | null = null;
function readFixed() {
  if (fixed) return fixed;
  const nav = (typeof navigator === 'undefined' ? {} : navigator) as {
    deviceMemory?: number;
    hardwareConcurrency?: number;
    connection?: { saveData?: boolean };
  };
  const memory = nav.deviceMemory;
  const cores = nav.hardwareConcurrency;
  fixed = {
    lowMemory: typeof memory === 'number' && memory > 0 && memory <= 4,
    fewCores: typeof cores === 'number' && cores > 0 && cores <= 6,
    saveData: nav.connection?.saveData === true,
  };
  return fixed;
}

export function readPowerSignals(): PowerSignals {
  if (typeof window === 'undefined') {
    return {
      coarsePointer: false,
      lowMemory: false,
      fewCores: false,
      saveData: false,
      reducedMotion: false,
      reducedTransparency: false,
    };
  }
  return {
    ...readFixed(),
    coarsePointer: query(COARSE),
    reducedMotion: query(MOTION),
    reducedTransparency: query(TRANSPARENCY),
  };
}

/** Whether `signals` say the device is low power. */
export function judgePower(signals: PowerSignals): boolean {
  return (
    signals.coarsePointer ||
    signals.lowMemory ||
    signals.fewCores ||
    signals.saveData ||
    signals.reducedMotion ||
    signals.reducedTransparency
  );
}

/** True when the expensive effects should take their cheap path. Not a hook: use it in event
    handlers, loops and plain modules (generate()); components call useLowPower(). */
export function isLowPower(): boolean {
  if (preference !== 'auto') return preference === 'low';
  return judgePower(readPowerSignals());
}

/** Whether the generate reveal is a plain fade for power reasons (reduced motion is checked by
    the reveal itself). The reveal is cheap enough to play on a phone: one scheduler, settled
    glyphs drawn once. So a coarse pointer or few cores do not stop it;
    only an app forcing `power="low"`, or Save-Data, does. */
export function revealIsPlain(): boolean {
  if (preference !== 'auto') return preference === 'low';
  return readFixed().saveData;
}

/** True when the device cannot afford the one thing the page is deciding about: a coarse
    pointer, for effects that only make sense under a mouse. */
export function hasCoarsePointer(): boolean {
  return typeof window !== 'undefined' && query(COARSE);
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  const lists: MediaQueryList[] = [];
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    for (const q of QUERIES) {
      try {
        const list = window.matchMedia(q);
        list.addEventListener('change', onChange);
        lists.push(list);
      } catch {
        /* no such query here */
      }
    }
  }
  return () => {
    listeners.delete(onChange);
    for (const list of lists) list.removeEventListener('change', onChange);
  };
}

/** Subscribe to changes of isLowPower() (a forced preference, a media query). */
export const subscribeLowPower = subscribe;

export function useLowPower(): boolean {
  return useSyncExternalStore(subscribe, isLowPower, () => false);
}

/** Force the signal either way (AppRoot's `power` prop); 'auto' goes back to reading the device. */
export function setPowerPreference(next: PowerPreference): void {
  if (preference === next) return;
  preference = next;
  notify();
}

/** Mirror the signal on <html data-power>, for CSS. Returns the stop function. */
export function bindPowerAttribute(root: HTMLElement = document.documentElement): () => void {
  const apply = () => {
    if (isLowPower()) root.setAttribute('data-power', 'low');
    else root.removeAttribute('data-power');
  };
  apply();
  const off = subscribe(apply);
  return () => {
    off();
    root.removeAttribute('data-power');
  };
}

/** Test seam: forget what was read once and the preference. */
export function resetLowPower(): void {
  fixed = null;
  preference = 'auto';
  notify();
}
