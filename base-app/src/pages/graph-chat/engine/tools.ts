import type { Block, ItemCard } from './spec';
import type { GraphStore } from './store';
import type { GraphEdge, Trace } from './types';

/* The only ways the assistant can read the graph: a short list of typed queries. A model (in a
   client build) or the keyword planner (in this demo) picks one and its arguments; it can never
   write its own query, so it cannot reach data it should not, and every answer is reproducible. */

export type ToolCall =
  | { tool: 'find_items'; args: { diets?: string[]; without?: string[]; category?: string } }
  | { tool: 'compare_items'; args: { ids: string[]; focus?: string } }
  | { tool: 'pairs_with'; args: { id: string } }
  | { tool: 'opening_hours'; args: { todayId: string } }
  | { tool: 'free_slots'; args: { dayId: string; people: number } }
  | { tool: 'location'; args: Record<string, never> }
  | { tool: 'faq'; args: { id: string } };

export interface ToolResult {
  blocks: Block[];
  trace: Trace;
}

class Tracer {
  nodes = new Set<string>();
  edges: GraphEdge[] = [];
  touch(id: string) {
    this.nodes.add(id);
  }
  walk(edge: GraphEdge) {
    this.nodes.add(edge.from);
    this.nodes.add(edge.to);
    this.edges.push(edge);
  }
  done(query: string): Trace {
    return { query, nodes: [...this.nodes], edges: this.edges };
  }
}

function card(g: GraphStore, id: string, t: Tracer): ItemCard {
  const node = g.node(id);
  if (node?.type !== 'item') throw new Error(`not an item: ${id}`);
  t.touch(id);
  const cat = g.out(id, 'IN_CATEGORY')[0];
  const diets = g.out(id, 'SUITS');
  const allergens = g.out(id, 'CONTAINS');
  return {
    id,
    name: node.label,
    price: Number(node.props.price),
    blurb: String(node.props.blurb ?? ''),
    category: cat?.node.label ?? '',
    diets: diets.map((d) => d.node.label),
    allergens: allergens.map((a) => a.node.label),
  };
}

function findItems(
  g: GraphStore,
  a: Extract<ToolCall, { tool: 'find_items' }>['args'],
): ToolResult {
  const t = new Tracer();
  let ids = g.ofType('item').map((i) => i.id);
  if (a.category) {
    const inCat = g.in(a.category, 'IN_CATEGORY');
    for (const x of inCat) t.walk(x.edge);
    const keep = new Set(inCat.map((x) => x.node.id));
    ids = ids.filter((id) => keep.has(id));
  }
  for (const diet of a.diets ?? []) {
    const current = new Set(ids);
    const suits = g.in(diet, 'SUITS').filter((x) => current.has(x.node.id));
    for (const x of suits) t.walk(x.edge);
    const keep = new Set(suits.map((x) => x.node.id));
    ids = ids.filter((id) => keep.has(id));
  }
  for (const allergen of a.without ?? []) {
    t.touch(allergen);
    const has = new Set(g.in(allergen, 'CONTAINS').map((x) => x.node.id));
    ids = ids.filter((id) => !has.has(id));
  }
  const items = ids.map((id) => card(g, id, t));
  const parts = [
    ...(a.diets ?? []).map((d) => g.node(d)?.label.toLowerCase()),
    ...(a.without ?? []).map((x) => `no ${g.node(x)?.label.toLowerCase()}`),
  ].filter(Boolean);
  const title = a.category
    ? `${g.node(a.category)?.label}${parts.length ? `, ${parts.join(', ')}` : ''}`
    : `Menu: ${parts.join(', ') || 'everything'}`;
  const blocks: Block[] = items.length
    ? [{ kind: 'items', title, items }]
    : [{ kind: 'text', text: 'Nothing on the menu fits all of that today.' }];
  return {
    blocks,
    trace: t.done(`find_items ${JSON.stringify(a)}`),
  };
}

function compareItems(g: GraphStore, a: { ids: string[]; focus?: string }): ToolResult {
  const t = new Tracer();
  const cards = a.ids.map((id) => card(g, id, t));
  const rows = ['Price', 'Size', 'Strength', 'Caffeine', 'Suits', 'Contains'];
  const columns = cards.map((c) => {
    const p = g.node(c.id)?.props ?? {};
    return {
      id: c.id,
      name: c.name,
      values: [
        `£${c.price.toFixed(2)}`,
        String(p.size ?? '–'),
        String(p.strength ?? '–'),
        String(p.caffeine ?? '–'),
        c.diets.join(', ') || '–',
        c.allergens.join(', ') || 'None listed',
      ],
    };
  });
  for (const id of a.ids) {
    for (const x of [...g.out(id, 'SUITS'), ...g.out(id, 'CONTAINS')]) t.walk(x.edge);
  }
  return {
    blocks: [
      {
        kind: 'compare',
        title: cards.map((c) => c.name).join(' vs '),
        rows,
        columns,
        cards,
        ...(a.focus && rows.includes(a.focus) ? { highlight: rows.indexOf(a.focus) } : {}),
      },
    ],
    trace: t.done(`compare_items ${JSON.stringify(a)}`),
  };
}

function pairsWith(g: GraphStore, a: { id: string }): ToolResult {
  const t = new Tracer();
  t.touch(a.id);
  const pairs = [...g.out(a.id, 'PAIRS_WITH'), ...g.in(a.id, 'PAIRS_WITH')];
  for (const p of pairs) t.walk(p.edge);
  const items = pairs.map((p) => card(g, p.node.id, t));
  const name = g.node(a.id)?.label ?? a.id;
  return {
    blocks: items.length
      ? [{ kind: 'items', title: `Goes well with the ${name.toLowerCase()}`, items }]
      : [
          {
            kind: 'text',
            text: `The team hasn't paired anything with the ${name.toLowerCase()} yet.`,
          },
        ],
    trace: t.done(`pairs_with ${JSON.stringify(a)}`),
  };
}

function openingHours(g: GraphStore, a: { todayId: string }): ToolResult {
  const t = new Tracer();
  const days = g.out('larch', 'OPEN_ON').map(({ node, edge }) => {
    t.walk(edge);
    return {
      id: node.id,
      label: node.label,
      open: Boolean(node.props.open),
      from: node.props.from as string | undefined,
      to: node.props.to as string | undefined,
      today: node.id === a.todayId,
    };
  });
  return { blocks: [{ kind: 'hours', days }], trace: t.done(`opening_hours ${JSON.stringify(a)}`) };
}

function freeSlots(g: GraphStore, a: { dayId: string; people: number }): ToolResult {
  const t = new Tracer();
  const day = g.node(a.dayId);
  if (day?.type !== 'day') throw new Error(`not a day: ${a.dayId}`);
  t.touch(day.id);
  const all = g.out(a.dayId, 'HAS_SLOT');
  for (const s of all) t.walk(s.edge);
  if (!all.length) {
    const bookable = g
      .ofType('day')
      .filter((d) => g.out(d.id, 'HAS_SLOT').length)
      .map((d) => d.label);
    return {
      blocks: [
        {
          kind: 'text',
          text: day.props.open
            ? `${day.label} is walk-in only. Tables can be booked on ${bookable.join(', ')}.`
            : `We're closed on ${day.label}s. Tables can be booked on ${bookable.join(', ')}.`,
        },
        { kind: 'suggestions', items: bookable.map((d) => `Book a table for ${a.people} on ${d}`) },
      ],
      trace: t.done(`free_slots ${JSON.stringify(a)}`),
    };
  }
  const slots = all
    .map(({ node }) => ({
      id: node.id,
      time: String(node.props.time),
      seats: Number(node.props.seats),
    }))
    .filter((s) => s.seats >= a.people);
  return {
    blocks: [{ kind: 'slots', dayId: day.id, day: day.label, people: a.people, slots }],
    trace: t.done(`free_slots ${JSON.stringify(a)}`),
  };
}

function location(g: GraphStore): ToolResult {
  const t = new Tracer();
  const home = g.out('larch', 'LOCATED_AT')[0];
  if (!home) return { blocks: [], trace: t.done('location: no address') };
  t.walk(home.edge);
  const near = g.out(home.node.id, 'NEAR');
  for (const x of near) t.walk(x.edge);
  const place = (id: string, main: boolean) => {
    const p = g.node(id)?.props ?? {};
    return {
      id,
      label: g.node(id)?.label ?? id,
      x: Number(p.x),
      y: Number(p.y),
      note: p.note as string | undefined,
      walk: p.walk as number | undefined,
      main,
    };
  };
  return {
    blocks: [
      {
        kind: 'map',
        address: String(home.node.props.address),
        places: [place(home.node.id, true), ...near.map((x) => place(x.node.id, false))],
      },
    ],
    trace: t.done('location {}'),
  };
}

function faq(g: GraphStore, a: { id: string }): ToolResult {
  const t = new Tracer();
  const node = g.node(a.id);
  if (node?.type !== 'faq') throw new Error(`not a faq: ${a.id}`);
  for (const x of g.out(a.id, 'ANSWERS')) t.walk(x.edge);
  return {
    blocks: [{ kind: 'faq', id: node.id, title: node.label, answer: String(node.props.answer) }],
    trace: t.done(`faq ${JSON.stringify(a)}`),
  };
}

export function runTool(g: GraphStore, call: ToolCall): ToolResult {
  switch (call.tool) {
    case 'find_items':
      return findItems(g, call.args);
    case 'compare_items':
      return compareItems(g, call.args);
    case 'pairs_with':
      return pairsWith(g, call.args);
    case 'opening_hours':
      return openingHours(g, call.args);
    case 'free_slots':
      return freeSlots(g, call.args);
    case 'location':
      return location(g);
    case 'faq':
      return faq(g, call.args);
  }
}
