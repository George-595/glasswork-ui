/* Draw on demand (I117). A frame only after a change, at most one per animation frame, at most
   `minInterval()` apart, none while hidden, and no animation frame pending when there is nothing
   to draw. Pure: the clock is handed in. */

export interface ScheduleDeps {
  request: (callback: (time: number) => void) => number;
  cancel: (handle: number) => void;
  /** Draw now. True when another frame is wanted (a view change still easing). */
  draw: (time: number) => boolean;
  /** Milliseconds that must pass between frames; 0 for every animation frame. */
  minInterval: () => number;
}

export interface Schedule {
  invalidate: () => void;
  setVisible: (visible: boolean) => void;
  dispose: () => void;
}

export function createSchedule({ request, cancel, draw, minInterval }: ScheduleDeps): Schedule {
  let pending: number | null = null;
  let dirty = false;
  let visible = true;
  let gone = false;
  let last = Number.NEGATIVE_INFINITY;

  const ask = () => {
    if (pending === null && visible && !gone && dirty) pending = request(frame);
  };

  function frame(time: number) {
    pending = null;
    if (gone || !visible) return;
    // 2 ms of slack, so "every other frame" of a 60 Hz screen is not missed by a hair
    if (time - last < minInterval() - 2) {
      ask();
      return;
    }
    last = time;
    dirty = false;
    if (draw(time)) dirty = true;
    ask();
  }

  return {
    invalidate() {
      dirty = true;
      ask();
    },
    setVisible(next) {
      visible = next;
      if (next) ask();
      else if (pending !== null) {
        cancel(pending);
        pending = null;
      }
    },
    dispose() {
      gone = true;
      if (pending !== null) cancel(pending);
      pending = null;
    },
  };
}

/** 30 frames a second on a touch screen; every animation frame otherwise. */
export const TOUCH_INTERVAL = 1000 / 30;
