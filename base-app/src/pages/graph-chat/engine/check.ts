import type { Block } from './spec';
import type { GraphStore } from './store';

/* Every block is checked against the graph before it is drawn: each id must exist with the right
   type, and every price, time and seat count must match the graph exactly. A block that fails is
   dropped and the failure is logged, so nothing made up (by a model, or a bug) reaches a customer. */
export function checkBlocks(g: GraphStore, blocks: Block[]): { ok: Block[]; problems: string[] } {
  const problems: string[] = [];
  const ok = blocks.filter((b) => {
    const p = problemWith(g, b);
    if (p) problems.push(`${b.kind}: ${p}`);
    return !p;
  });
  return { ok, problems };
}

function problemWith(g: GraphStore, b: Block): string | null {
  switch (b.kind) {
    case 'items':
      for (const i of b.items) {
        const n = g.node(i.id);
        if (n?.type !== 'item') return `unknown item ${i.id}`;
        if (Number(n.props.price) !== i.price) return `wrong price for ${i.id}`;
        const allergens = g
          .out(i.id, 'CONTAINS')
          .map((a) => a.node.label)
          .sort();
        if (allergens.join() !== [...i.allergens].sort().join())
          return `allergens differ for ${i.id}`;
      }
      return null;
    case 'compare':
      for (const c of b.columns) if (g.node(c.id)?.type !== 'item') return `unknown item ${c.id}`;
      for (const c of b.cards)
        if (Number(g.node(c.id)?.props.price) !== c.price) return `wrong price for ${c.id}`;
      return null;
    case 'slots':
      for (const s of b.slots) {
        const n = g.node(s.id);
        if (n?.type !== 'slot') return `unknown slot ${s.id}`;
        if (Number(n.props.seats) !== s.seats || n.props.time !== s.time)
          return `slot ${s.id} differs`;
        if (s.seats < b.people) return `slot ${s.id} too small`;
      }
      return null;
    case 'hours':
      for (const d of b.days) {
        const n = g.node(d.id);
        if (n?.type !== 'day' || Boolean(n.props.open) !== d.open) return `day ${d.id} differs`;
        if (d.open && (n.props.from !== d.from || n.props.to !== d.to))
          return `hours for ${d.id} differ`;
      }
      return null;
    case 'map':
      for (const p of b.places) if (g.node(p.id)?.type !== 'place') return `unknown place ${p.id}`;
      return null;
    case 'faq': {
      const n = g.node(b.id);
      if (n?.type !== 'faq' || n.props.answer !== b.answer) return `faq ${b.id} differs`;
      return null;
    }
    default:
      return null;
  }
}
