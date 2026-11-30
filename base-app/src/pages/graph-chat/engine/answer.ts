import { checkBlocks } from './check';
import type { Planner } from './planner';
import type { Block } from './spec';
import type { GraphStore } from './store';
import { runTool, type ToolCall } from './tools';
import type { Trace } from './types';

export interface Answer {
  blocks: Block[];
  call: ToolCall | null;
  trace: Trace | null;
  /** One line per question, for the owner's monthly "what people asked" report. */
  log: { at: string; question: string; tool: string | null; answered: boolean; problems: string[] };
}

const HANDOFF_SUGGESTIONS = [
  'Are you open now?',
  'Book a table for 4 on Saturday',
  'Anything vegan and nut-free?',
];

export function answer(
  g: GraphStore,
  planner: Planner,
  question: string,
  ctx: { todayId: string; now?: Date },
): Answer {
  const at = (ctx.now ?? new Date()).toISOString();
  const call = planner.plan(question, ctx);
  const biz = g.node('larch');
  const handoff = (reason: string): Block[] => [
    { kind: 'handoff', reason, phone: String(biz?.props.phone), email: String(biz?.props.email) },
    { kind: 'suggestions', items: HANDOFF_SUGGESTIONS },
  ];
  if (!call) {
    return {
      blocks: handoff("I can only answer from the café's own records, and they don't cover that."),
      call: null,
      trace: null,
      log: { at, question, tool: null, answered: false, problems: [] },
    };
  }
  let result: ReturnType<typeof runTool>;
  try {
    result = runTool(g, call);
  } catch (e) {
    return {
      blocks: handoff('Something went wrong looking that up.'),
      call,
      trace: null,
      log: { at, question, tool: call.tool, answered: false, problems: [String(e)] },
    };
  }
  const { ok, problems } = checkBlocks(g, result.blocks);
  const next = followUps(g, call, ok).filter(
    (q) => q !== question && planner.plan(q, ctx) !== null,
  );
  if (ok.length && next.length && !ok.some((b) => b.kind === 'suggestions')) {
    ok.push({ kind: 'suggestions', items: next.slice(0, 3) });
  }
  return {
    blocks: ok.length ? ok : handoff('I could not check that answer, so I will not guess.'),
    call,
    trace: result.trace,
    log: { at, question, tool: call.tool, answered: ok.length > 0, problems },
  };
}

/* Next questions, drawn from the graph around the answer (what pairs with the first item, a table
   on the next bookable day...). Each is run through the planner first and dropped if it could not
   be answered, so the assistant never suggests a question it cannot answer. */
function followUps(g: GraphStore, call: ToolCall, blocks: Block[]): string[] {
  const items = blocks.flatMap((b) => (b.kind === 'items' ? b.items : []));
  const lower = (s: string) => s.toLowerCase();
  switch (call.tool) {
    case 'find_items': {
      const out: string[] = [];
      const paired = items.find((i) => g.out(i.id, 'PAIRS_WITH').length > 0);
      if (paired) out.push(`What goes with the ${lower(paired.name)}?`);
      const [x, y] = items;
      if (x && y) out.push(`Compare the ${lower(x.name)} and ${lower(y.name)}`);
      out.push('Book a table for 2 on Saturday');
      return out;
    }
    case 'compare_items': {
      const first = g.node(call.args.ids[0] ?? '');
      return [
        ...(first ? [`What goes with the ${lower(first.label)}?`] : []),
        'Anything vegan and nut-free?',
        'Book a table for 2 on Saturday',
      ];
    }
    case 'pairs_with':
      return ['Book a table for 2 on Saturday', 'Where can I park?'];
    case 'free_slots':
      return ['Where can I park?', 'Can I bring my dog?', 'Are you open now?'];
    case 'opening_hours':
      return ['Book a table for 2 on Saturday', 'Where can I park?'];
    case 'location':
      return ['Is it step-free?', 'Are you open now?'];
    case 'faq':
      return ['Where can I park?', 'Are you open now?'];
  }
}
