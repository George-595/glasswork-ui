/* Which markers get their own button, where, and which share a count. Pure, screen px.
   A button is never drawn outside its marker's own area, nor far from where the marker is. Markers
   join a cluster by their distance to its own centre (its first member by id), never by chain, and
   never across areas. Two to four are nudged apart if their area has room; otherwise, and from
   five, they share one button. */
import { pointInPolygon, polygonArea } from './geometry';
import type { PlanArea, PlanMarker, PlanPoint } from './types';

export interface ClusterItem {
  id: string;
  /** Where the marker really is. */
  at: PlanPoint;
  /** Its area's id; '' for none. Only markers of one area share a button. */
  area: string;
  /** That area on screen, to stay inside; null when it cannot be drawn. */
  outline: readonly PlanPoint[] | null;
  /** Never counted: urgent, or chosen. */
  solo?: boolean;
  /** Never moved either: chosen, or being dragged. */
  fixed?: boolean;
}

export interface ClusterSizes {
  /** A button's side, px: two may overlap by 4. */
  size: number;
  /** The furthest a button is drawn from a marker it stands for, px. */
  reach: number;
}

/** A patch of the screen buttons should leave readable: a room's name chip. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A button's drawn disc is 32 px, however large its target; with a little air. */
const DRAWN = 17;

const covers = (p: PlanPoint, box: Box) =>
  Math.hypot(
    Math.max(0, Math.abs(p.x - box.x) - box.width / 2),
    Math.max(0, Math.abs(p.y - box.y) - box.height / 2),
  ) < DRAWN;

export interface MarkerButton {
  /** One id, or the members of a count, in id order. */
  ids: string[];
  at: PlanPoint;
}

export interface ClusterLayout {
  buttons: MarkerButton[];
  /** Which cluster each marker is in, to hand back next time: a cluster then lets go later than
      it takes in, so nothing flickers while the view moves. */
  seeds: ReadonlyMap<string, string>;
}

/** The area a marker belongs to: the one it names, else the smallest it stands in. */
export function areaOfMarker(marker: PlanMarker, areas: readonly PlanArea[]): PlanArea | undefined {
  const named = areas.find((a) => a.id === marker.areaId);
  if (named) return named;
  const around = areas
    .filter((a) => a.outline.length >= 3 && pointInPolygon(marker, a.outline))
    .toSorted((a, b) => polygonArea(a.outline) - polygonArea(b.outline));
  return around[0] ?? areas.find((a) => a.label === marker.area);
}

/** A marker's area as PlanMarkers wants it: its id, and its outline where `toScreen` puts it. */
export function screenArea(
  marker: PlanMarker,
  areas: readonly PlanArea[],
  toScreen: (p: PlanPoint) => PlanPoint | null,
): { id: string; label: string; outline: PlanPoint[] | null } | null {
  const area = areaOfMarker(marker, areas);
  if (!area) return null;
  const outline = area.outline.map(toScreen);
  return {
    id: area.id,
    label: area.label,
    outline: outline.every((p) => p !== null) ? outline : null,
  };
}

interface Node {
  seed: ClusterItem;
  members: ClusterItem[];
  at: PlanPoint;
}

const apart = (a: PlanPoint, b: PlanPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const byId = (a: ClusterItem, b: ClusterItem) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/* a server and a browser may differ in the last digits of a sine */
const rounded = (p: PlanPoint) => ({
  x: Math.round(p.x * 100) / 100,
  y: Math.round(p.y * 100) / 100,
});

/** A pixel or more inside: a point on the edge is as much next door's. */
const within = (p: PlanPoint, outline: readonly PlanPoint[]) =>
  [-1, 1].every(
    (d) =>
      pointInPolygon({ x: p.x + d, y: p.y }, outline) &&
      pointInPolygon({ x: p.x, y: p.y + d }, outline),
  );

/** May a button for these markers stand here? Where a marker really is, it always may. */
function allowed(p: PlanPoint, members: readonly ClusterItem[], reach: number): boolean {
  return members.every((m) => {
    const moved = apart(p, m.at);
    if (moved < 0.01) return true;
    return moved <= reach + 0.01 && (!m.outline || within(p, m.outline));
  });
}

/** `from` moved by (dx, dy), or as much of that as is allowed. */
function step(
  from: PlanPoint,
  dx: number,
  dy: number,
  members: readonly ClusterItem[],
  reach: number,
): PlanPoint {
  for (let part = 1; part > 0.1; part /= 2) {
    const to = { x: from.x + dx * part, y: from.y + dy * part };
    if (allowed(to, members, reach)) return to;
  }
  // blocked one way: slide along the other
  for (const to of [
    { x: from.x + dx, y: from.y },
    { x: from.x, y: from.y + dy },
  ])
    if (allowed(to, members, reach)) return to;
  return from;
}

/** The way from b to a, one unit long; for two on one spot, a way chosen by `turn`. */
function away(a: PlanPoint, b: PlanPoint, turn: number): PlanPoint {
  const d = apart(a, b);
  if (d > 0.01) return { x: (a.x - b.x) / d, y: (a.y - b.y) / d };
  return { x: Math.cos(turn), y: Math.sin(turn) };
}

/** Centres first, then everyone else to the nearest: so a second look at the same plan, handed
    this one's clusters, draws it the same. */
function seeded(
  items: readonly ClusterItem[],
  { size, reach }: ClusterSizes,
  previous: ReadonlyMap<string, string>,
): Node[] {
  const near = size - 4;
  const kept = (item: ClusterItem, node: Node) => previous.get(item.id) === node.seed.id;
  const takes = (node: Node, item: ClusterItem) =>
    !item.solo &&
    !node.seed.solo &&
    node.seed.area === item.area &&
    apart(item.at, node.seed.at) < Math.min(reach, kept(item, node) ? near * 1.15 : near);
  // the chosen and urgent first, then last time's centres, so they stay centres
  const rank = (m: ClusterItem) => (m.solo ? 0 : previous.get(m.id) === m.id ? 1 : 2);
  const nodes: Node[] = [];
  const rest: ClusterItem[] = [];
  for (const item of items.toSorted((a, b) => rank(a) - rank(b) || byId(a, b))) {
    if (nodes.some((node) => takes(node, item))) rest.push(item);
    else nodes.push({ seed: item, members: [item], at: item.at });
  }
  for (const item of rest) {
    // the one it was in, while that still reaches it
    const off = (node: Node) => (kept(item, node) ? -1 : apart(item.at, node.seed.at));
    const home = nodes.filter((node) => takes(node, item)).toSorted((a, b) => off(a) - off(b))[0];
    home?.members.push(item);
  }
  // the order buttons are pushed and placed in, whatever last time was
  return nodes.toSorted(
    (a, b) => Number(!a.seed.solo) - Number(!b.seed.solo) || byId(a.seed, b.seed),
  );
}

/** Push centres that still lie on one another (across a wall, or beside an urgent one) apart. */
function separate(nodes: readonly Node[], { size, reach }: ClusterSizes): void {
  // a hair over, so halving steps arrive
  const near = size - 3.75;
  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i] as Node;
        const b = nodes[j] as Node;
        const short = near - apart(a.at, b.at);
        if (short <= 0.01) continue;
        const way = away(a.at, b.at, j);
        const share = a.seed.fixed || b.seed.fixed ? short : short / 2 + 0.1;
        for (const [node, sign] of [
          [a, 1],
          [b, -1],
        ] as const) {
          if (node.seed.fixed) continue;
          const to = step(node.at, sign * way.x * share, sign * way.y * share, node.members, reach);
          moved ||= to !== node.at;
          node.at = to;
        }
      }
    if (!moved) return;
  }
}

/** Places for two to four that do not overlap each other or `others`, or null. */
function nudged(
  node: Node,
  others: readonly PlanPoint[],
  { size, reach }: ClusterSizes,
): PlanPoint[] | null {
  const near = size - 4;
  const at = node.members.map((m) => m.at);
  for (let pass = 0; pass < 24; pass++) {
    let clear = true;
    for (let i = 0; i < at.length; i++) {
      const me = at[i] as PlanPoint;
      let dx = 0;
      let dy = 0;
      const push = (from: PlanPoint, share: number) => {
        const short = near - apart(me, from);
        if (short <= 0.01) return;
        clear = false;
        const way = away(me, from, Math.PI + (2 * Math.PI * i) / at.length);
        dx += way.x * (short * share + 0.2);
        dy += way.y * (short * share + 0.2);
      };
      for (let j = 0; j < at.length; j++) if (j !== i) push(at[j] as PlanPoint, 0.5);
      for (const other of others) push(other, 1);
      if (dx || dy) at[i] = step(me, dx, dy, [node.members[i] as ClusterItem], reach);
    }
    if (clear) return at;
  }
  return null;
}

/** Move each button that lies on a name to the nearest place off it that its rules allow. */
function clearNames(
  buttons: MarkerButton[],
  items: readonly ClusterItem[],
  { size, reach }: ClusterSizes,
  names: readonly Box[],
): void {
  if (names.length === 0) return;
  const byIds = new Map(items.map((i) => [i.id, i]));
  for (const button of buttons) {
    const members = button.ids.map((id) => byIds.get(id) as ClusterItem);
    if (members.some((m) => m.fixed) || !names.some((n) => covers(button.at, n))) continue;
    const free = (p: PlanPoint) =>
      !names.some((n) => covers(p, n)) &&
      allowed(p, members, reach) &&
      buttons.every((other) => other === button || apart(p, other.at) >= size - 4);
    search: for (let r = 4; r <= reach * 2; r += 4)
      for (let k = 0; k < 16; k++) {
        const turn = (k / 16) * Math.PI * 2;
        const to = rounded({
          x: button.at.x + r * Math.cos(turn),
          y: button.at.y + r * Math.sin(turn),
        });
        if (!free(to)) continue;
        button.at = to;
        break search;
      }
  }
}

export function clusterMarkers(
  items: readonly ClusterItem[],
  sizes: ClusterSizes,
  previous: ReadonlyMap<string, string> = new Map(),
  names: readonly Box[] = [],
): ClusterLayout {
  const nodes = seeded(items, sizes, previous);
  separate(nodes, sizes);
  const buttons: MarkerButton[] = [];
  const seeds = new Map<string, string>();
  // what a nudged button must keep clear of: every other centre, and the buttons already placed
  const taken = new Map<Node, PlanPoint[]>(nodes.map((n) => [n, [n.at]]));
  for (const node of nodes) {
    const members = node.members.toSorted(byId);
    for (const m of members) seeds.set(m.id, node.seed.id);
    const [only] = members;
    if (members.length === 1 && only) {
      buttons.push({ ids: [only.id], at: rounded(node.at) });
      continue;
    }
    const others = [...taken].flatMap(([other, at]) => (other === node ? [] : at));
    const places = members.length <= 4 ? nudged({ ...node, members }, others, sizes) : null;
    if (places) {
      taken.set(node, places);
      for (const [i, m] of members.entries())
        buttons.push({ ids: [m.id], at: rounded(places[i] as PlanPoint) });
    } else buttons.push({ ids: members.map((m) => m.id), at: rounded(node.at) });
  }
  clearNames(buttons, items, sizes, names);
  return { buttons, seeds };
}
