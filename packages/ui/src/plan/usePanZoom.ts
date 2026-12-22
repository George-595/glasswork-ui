/* usePanZoom — zoom and pan on top of a fitted plan: two-finger pinch and pan, a mouse drag, the
   wheel, and functions for toolbar buttons so nothing needs a drag. One finger is left to scroll
   the page. Nothing here animates. */
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { PlanTransform } from './geometry';
import type { PlanPoint } from './types';

interface Pan {
  k: number;
  x: number;
  y: number;
}
const HOME: Pan = { k: 1, x: 0, y: 0 };
const MIN = 0.5;
const MAX = 8;
const STEP = 1.4;

const zoomPan = (v: Pan, at: PlanPoint, factor: number): Pan => {
  const k = Math.min(MAX, Math.max(MIN, v.k * factor));
  const r = k / v.k;
  return { k, x: at.x - (at.x - v.x) * r, y: at.y - (at.y - v.y) * r };
};

const local = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

export function usePanZoom(
  fit: PlanTransform,
  size: { width: number; height: number },
  /** Changing it (another floor) goes back to fit. */
  resetKey = '',
) {
  const [state, setState] = useState({ key: resetKey, pan: HOME });
  const pan = state.key === resetKey ? state.pan : HOME;
  const current = useRef(pan);
  useEffect(() => {
    current.current = pan;
  }, [pan]);
  const change = useCallback(
    (next: (v: Pan) => Pan) =>
      setState((s) => {
        const value = next(s.key === resetKey ? s.pan : HOME);
        current.current = value;
        return { key: resetKey, pan: value };
      }),
    [resetKey],
  );

  const transform: PlanTransform = {
    scale: fit.scale * pan.k,
    x: fit.x * pan.k + pan.x,
    y: fit.y * pan.k + pan.y,
  };

  const centre = { x: size.width / 2, y: size.height / 2 };
  const zoomBy = (factor: number) => change((v) => zoomPan(v, centre, factor));
  const panBy = (dx: number, dy: number) => change((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  /** Pan just far enough to bring a screen point inside the box. */
  const reveal = (p: PlanPoint, margin = 32) => {
    const shift = (at: number, length: number) =>
      at < margin ? margin - at : at > length - margin ? length - margin - at : 0;
    const dx = shift(p.x, size.width);
    const dy = shift(p.y, size.height);
    if (dx || dy) panBy(dx, dy);
  };

  /* gestures */
  const pointers = useRef(new Map<number, PlanPoint>());
  const travelled = useRef(0);
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (pointers.current.size === 0) travelled.current = 0;
    pointers.current.set(e.pointerId, local(e));
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const from = pointers.current.get(e.pointerId);
    if (!from) return;
    const to = local(e);
    pointers.current.set(e.pointerId, to);
    const others = [...pointers.current].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    const other = others[0];
    if (other) {
      // pinch: scale about the midpoint, and follow it
      const before = Math.hypot(from.x - other.x, from.y - other.y);
      const after = Math.hypot(to.x - other.x, to.y - other.y);
      const mid = { x: (to.x + other.x) / 2, y: (to.y + other.y) / 2 };
      travelled.current += 100;
      change((v) => {
        const z = zoomPan(v, mid, before > 0 ? after / before : 1);
        return { ...z, x: z.x + (to.x - from.x) / 2, y: z.y + (to.y - from.y) / 2 };
      });
    } else if (e.pointerType === 'mouse' && e.buttons === 1) {
      travelled.current += Math.hypot(to.x - from.x, to.y - from.y);
      if (travelled.current > 4) panBy(to.x - from.x, to.y - from.y);
    } else travelled.current += Math.hypot(to.x - from.x, to.y - from.y);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    pointers.current.delete(e.pointerId);
  };

  /* A mouse drag that goes over something lying on the plan (a marker), or off it, carries on. */
  const onPointerLeave = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse' && e.buttons === 1 && pointers.current.has(e.pointerId))
      e.currentTarget.setPointerCapture?.(e.pointerId);
    else onPointerUp(e);
  };

  // wheel and two-finger touch need non-passive listeners to hold the page still
  const [node, ref] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!node) return;
    const wheel = (e: WheelEvent) => {
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      const k = current.current.k;
      // at either limit the page scrolls as usual
      if ((factor > 1 && k >= MAX) || (factor < 1 && k <= MIN)) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      const at = { x: e.clientX - r.left, y: e.clientY - r.top };
      change((v) => zoomPan(v, at, factor));
    };
    const touch = (e: TouchEvent) => {
      if (e.touches.length > 1) e.preventDefault();
    };
    node.addEventListener('wheel', wheel, { passive: false });
    node.addEventListener('touchmove', touch, { passive: false });
    return () => {
      node.removeEventListener('wheel', wheel);
      node.removeEventListener('touchmove', touch);
    };
  }, [node, change]);

  return {
    transform,
    zoom: pan.k,
    moved: pan.k !== 1 || pan.x !== 0 || pan.y !== 0,
    zoomIn: () => zoomBy(STEP),
    zoomOut: () => zoomBy(1 / STEP),
    fit: () => change(() => HOME),
    panBy,
    reveal,
    ref,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onPointerLeave,
    },
    /** True after a drag or a pinch: the click that follows is not a tap. */
    dragged: () => travelled.current > 4,
  };
}

export type PanZoom = ReturnType<typeof usePanZoom>;
