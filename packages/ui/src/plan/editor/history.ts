/* Undo and redo over whole floors: the editor keeps no other saved state. */
import type { PlanFloor } from '../types';

export const HISTORY_LIMIT = 50;

export interface History {
  past: readonly PlanFloor[];
  future: readonly PlanFloor[];
}

export const emptyHistory: History = { past: [], future: [] };

/** Remember `before`, the floor as it was until this change. */
export function push(h: History, before: PlanFloor): History {
  return { past: [...h.past, before].slice(-HISTORY_LIMIT), future: [] };
}

export function undo(h: History, now: PlanFloor): { history: History; floor: PlanFloor } | null {
  const floor = h.past.at(-1);
  return floor
    ? { floor, history: { past: h.past.slice(0, -1), future: [now, ...h.future] } }
    : null;
}

export function redo(h: History, now: PlanFloor): { history: History; floor: PlanFloor } | null {
  const floor = h.future[0];
  return floor ? { floor, history: { past: [...h.past, now], future: h.future.slice(1) } } : null;
}
