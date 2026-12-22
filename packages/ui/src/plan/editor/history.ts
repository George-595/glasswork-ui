/* Undo and redo. A step records only what the person did (a floor before and after, or a device
   moved), and is applied to the floor as it is now, so a change that arrived from elsewhere in the
   meantime is left alone. */
import type { PlanFloor, PlanPoint } from '../types';

export const HISTORY_LIMIT = 50;

export type Step =
  | { kind: 'floor'; before: PlanFloor; after: PlanFloor }
  | { kind: 'marker'; id: string; from: PlanPoint; to: PlanPoint };

export interface History {
  past: readonly Step[];
  future: readonly Step[];
}

export const emptyHistory: History = { past: [], future: [] };

export function push(h: History, step: Step): History {
  return { past: [...h.past, step].slice(-HISTORY_LIMIT), future: [] };
}

/** Replace the last step, for one field typed letter by letter; a step back to the start goes. */
export function amend(h: History, step: Step): History {
  const past = h.past.slice(0, -1);
  if (step.kind === 'floor' && same(step.before, step.after)) return { past, future: [] };
  return { past: [...past, step], future: [] };
}

export function undo(h: History): { history: History; step: Step } | null {
  const step = h.past.at(-1);
  return step
    ? { step, history: { past: h.past.slice(0, -1), future: [step, ...h.future] } }
    : null;
}

export function redo(h: History): { history: History; step: Step } | null {
  const step = h.future[0];
  return step ? { step, history: { past: [...h.past, step], future: h.future.slice(1) } } : null;
}

/** Equal by value, for the plain data a plan is made of. */
export function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((k) =>
    same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/* Carry the change from `from` to `to` over onto `now`, item by item and field by field. Where
   `now` no longer holds what `from` held, someone else changed it: it stays. */
function carry<T extends { id: string }>(
  now: readonly T[],
  from: readonly T[],
  to: readonly T[],
): T[] {
  const was = new Map(from.map((i) => [i.id, i]));
  const will = new Map(to.map((i) => [i.id, i]));
  const out = now.flatMap((item) => {
    const a = was.get(item.id);
    const b = will.get(item.id);
    if (!a) return [item];
    if (!b) return same(item, a) ? [] : [item];
    const next = { ...item } as Record<string, unknown>;
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const before = (a as Record<string, unknown>)[k];
      const after = (b as Record<string, unknown>)[k];
      if (!same(before, after) && same(next[k], before)) next[k] = after;
    }
    return [next as T];
  });
  const present = new Set(now.map((i) => i.id));
  to.forEach((item, at) => {
    if (!was.has(item.id) && !present.has(item.id)) out.splice(Math.min(at, out.length), 0, item);
  });
  return out;
}

export function rebase(now: PlanFloor, from: PlanFloor, to: PlanFloor): PlanFloor {
  return {
    ...now,
    walls: carry(now.walls, from.walls, to.walls),
    openings: carry(now.openings, from.openings, to.openings),
    areas: carry(now.areas, from.areas, to.areas),
  };
}
