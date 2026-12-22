/* Pointer, touch and wheel to camera changes: one finger (or the left button) turns, two
   fingers pan and pinch, a right drag or Shift drag pans, the wheel zooms. Pure reducers and a
   thin binder. The toolbar has a button to turn, tilt, pan and zoom, so none of this needs a
   drag or a second finger. */
import { type Bounds3, clampOrbit, FOV_Y, type Orbit, type Vec3 } from './math';

export type Change =
  | { type: 'turn'; dx: number; dy: number }
  | { type: 'pan'; dx: number; dy: number }
  /** `factor` multiplies the distance: under 1 is closer. */
  | { type: 'zoom'; factor: number };

export type Command =
  | 'turn-left'
  | 'turn-right'
  | 'tilt-up'
  | 'tilt-down'
  | 'zoom-in'
  | 'zoom-out'
  | 'pan-left'
  | 'pan-right'
  | 'pan-up'
  | 'pan-down';

/** A pan button moves the view by this share of the viewport's height, out of 100. */
const PAN_STEP = 15;

interface Pointer {
  id: number;
  x: number;
  y: number;
  /** A right button or Shift: a single pointer pans. */
  pan: boolean;
}

export type Gesture = readonly Pointer[];

const rad = (deg: number) => (deg * Math.PI) / 180;

export function pointerDown(gesture: Gesture, pointer: Pointer): Gesture {
  const others = gesture.filter((p) => p.id !== pointer.id);
  // a third finger is ignored
  return others.length >= 2 ? others : [...others, pointer];
}

export const pointerUp = (gesture: Gesture, id: number): Gesture =>
  gesture.filter((p) => p.id !== id);

const middle = (a: Pointer, b: Pointer) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = (a: Pointer, b: Pointer) => Math.hypot(a.x - b.x, a.y - b.y);

export function pointerMove(
  gesture: Gesture,
  id: number,
  x: number,
  y: number,
): { gesture: Gesture; changes: Change[] } {
  const moved = gesture.find((p) => p.id === id);
  if (!moved) return { gesture, changes: [] };
  const next = gesture.map((p) => (p.id === id ? { ...p, x, y } : p));
  const [a, b] = gesture;
  const [c, d] = next;
  if (a && b && c && d) {
    const from = middle(a, b);
    const to = middle(c, d);
    const before = apart(a, b);
    const after = apart(c, d);
    const changes: Change[] = [{ type: 'pan', dx: to.x - from.x, dy: to.y - from.y }];
    if (before > 0 && after > 0) changes.push({ type: 'zoom', factor: before / after });
    return { gesture: next, changes };
  }
  const type = moved.pan ? 'pan' : 'turn';
  return { gesture: next, changes: [{ type, dx: x - moved.x, dy: y - moved.y }] };
}

/** One wheel notch (or a trackpad's pinch, which arrives as a wheel with Ctrl). */
export function wheelChange(deltaY: number, deltaMode: number, ctrl = false): Change {
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1);
  const factor = Math.exp(Math.min(200, Math.max(-200, pixels)) * (ctrl ? 0.01 : 0.0015));
  return { type: 'zoom', factor };
}

/** The camera after a change; `height` is the viewport's, so a pan follows the finger. */
export function applyChange(orbit: Orbit, change: Change, height: number, limits?: Bounds3): Orbit {
  if (change.type === 'zoom') {
    return clampOrbit({ ...orbit, distance: orbit.distance * change.factor }, limits);
  }
  if (change.type === 'turn') {
    return clampOrbit(
      { ...orbit, yaw: orbit.yaw - change.dx * 0.4, pitch: orbit.pitch + change.dy * 0.3 },
      limits,
    );
  }
  const metres = (2 * orbit.distance * Math.tan(rad(FOV_Y) / 2)) / Math.max(1, height);
  const sin = Math.sin(rad(orbit.yaw));
  const cos = Math.cos(rad(orbit.yaw));
  const right = change.dx * metres;
  // the ground is seen at a slant, so a drag up or down covers more of it
  const forward = (change.dy * metres) / Math.max(0.4, Math.sin(rad(orbit.pitch)));
  const [x, y, z] = orbit.target;
  const target: Vec3 = [x - cos * right - sin * forward, y, z + sin * right - cos * forward];
  return clampOrbit({ ...orbit, target }, limits);
}

/* looking left is dragging the picture right */
const PANS: Partial<Record<Command, readonly [number, number]>> = {
  'pan-left': [PAN_STEP, 0],
  'pan-right': [-PAN_STEP, 0],
  'pan-up': [0, PAN_STEP],
  'pan-down': [0, -PAN_STEP],
};

export function applyCommand(orbit: Orbit, command: Command, limits?: Bounds3): Orbit {
  const pan = PANS[command];
  if (pan) return applyChange(orbit, { type: 'pan', dx: pan[0], dy: pan[1] }, 100, limits);
  const next: Partial<Orbit> = {
    'turn-left': { yaw: orbit.yaw - 15 },
    'turn-right': { yaw: orbit.yaw + 15 },
    'tilt-up': { pitch: orbit.pitch + 10 },
    'tilt-down': { pitch: orbit.pitch - 10 },
    'zoom-in': { distance: orbit.distance * 0.8 },
    'zoom-out': { distance: orbit.distance * 1.25 },
  }[command as Exclude<Command, `pan-${string}`>];
  return clampOrbit({ ...orbit, ...next }, limits);
}

/* the right button pans, so no menu opens over the picture */
const noMenu = (event: Event) => event.preventDefault();

/** Listen on the canvas's host. Returns the function that stops. `onChange` answers false when
    the change does nothing (a zoom already at its limit): the wheel then scrolls the page. */
export function bindControls(
  element: HTMLElement,
  onChange: (change: Change) => boolean | undefined,
): () => void {
  let gesture: Gesture = [];
  const down = (event: PointerEvent) => {
    // no text selection or image drag starts under the finger
    event.preventDefault();
    element.setPointerCapture?.(event.pointerId);
    gesture = pointerDown(gesture, {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      pan: event.button === 2 || event.shiftKey,
    });
  };
  const move = (event: PointerEvent) => {
    const result = pointerMove(gesture, event.pointerId, event.clientX, event.clientY);
    gesture = result.gesture;
    for (const change of result.changes) onChange(change);
  };
  const up = (event: PointerEvent) => {
    gesture = pointerUp(gesture, event.pointerId);
  };
  const wheel = (event: WheelEvent) => {
    const used = onChange(wheelChange(event.deltaY, event.deltaMode, event.ctrlKey));
    if (used !== false) event.preventDefault();
  };
  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', up);
  element.addEventListener('pointercancel', up);
  element.addEventListener('lostpointercapture', up);
  element.addEventListener('wheel', wheel, { passive: false });
  element.addEventListener('contextmenu', noMenu);
  return () => {
    element.removeEventListener('pointerdown', down);
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', up);
    element.removeEventListener('pointercancel', up);
    element.removeEventListener('lostpointercapture', up);
    element.removeEventListener('wheel', wheel);
    element.removeEventListener('contextmenu', noMenu);
  };
}
