/* The golden questions: what the café's assistant must answer, and how, from the graph alone. */
import { describe, expect, it } from 'vitest';
import { answer } from './answer';
import { checkBlocks } from './check';
import { recognise } from './entities';
import { edges, nodes } from './larch-and-loaf';
import { KeywordPlanner } from './planner';
import type { Block } from './spec';
import { MemoryGraphStore } from './store';

const graph = new MemoryGraphStore(nodes, edges);
const planner = new KeywordPlanner(graph);
const ask = (q: string, todayId = 'sat') =>
  answer(graph, planner, q, { todayId, now: new Date(0) });
const block = <K extends Block['kind']>(blocks: Block[], kind: K) =>
  blocks.find((b) => b.kind === kind) as Extract<Block, { kind: K }> | undefined;

describe('graph chat answers', () => {
  it('vegan and nut-free leaves out the walnut banana bread', () => {
    const items = block(ask("Anything vegan that's nut-free?").blocks, 'items')?.items ?? [];
    const ids = items.map((i) => i.id);
    expect(ids).toContain('oat-latte');
    expect(ids).toContain('coconut-flapjack');
    expect(ids).not.toContain('banana-bread');
    for (const i of items) {
      expect(i.diets).toContain('Vegan');
      expect(i.allergens).not.toContain('Nuts');
    }
  });

  it('compares two coffees with the asked-about row marked', () => {
    const c = block(ask('Flat white or oat latte, which is stronger?').blocks, 'compare');
    expect(c?.columns.map((x) => x.id)).toEqual(['flat-white', 'oat-latte']);
    expect(c?.columns[0]?.values[0]).toBe('£3.40');
    expect(c?.rows[c.highlight ?? -1]).toBe('Strength');
  });

  it('offers only tables big enough, and says when a day is walk-in only', () => {
    const s = block(ask('Can I book a table for 4 on Saturday?').blocks, 'slots');
    expect(s?.dayId).toBe('sat');
    expect(s?.slots.map((x) => x.time)).toEqual(['10:30', '13:30', '15:00']);
    expect(block(ask('table for 2 on tuesday').blocks, 'text')?.text).toMatch(/walk-in only/);
  });

  it('marks today in the opening hours', () => {
    const h = block(ask('Are you open now?', 'sun').blocks, 'hours');
    expect(h?.days.find((d) => d.today)?.id).toBe('sun');
    expect(h?.days.find((d) => d.id === 'mon')?.open).toBe(false);
  });

  it('answers parking, FAQs and pairings from the graph', () => {
    expect(
      block(ask('Where can I park?').blocks, 'map')?.places.some((p) => p.id === 'car-park'),
    ).toBe(true);
    expect(block(ask('Can I bring my dog?').blocks, 'faq')?.id).toBe('faq-dogs');
    expect(block(ask('Do you do wedding cakes?').blocks, 'faq')?.id).toBe('faq-orders');
    const ids = block(ask('What goes with a cinnamon bun?').blocks, 'items')?.items.map(
      (i) => i.id,
    );
    expect(ids?.sort()).toEqual(['chai', 'flat-white']);
  });

  it('finds an FAQ whatever the hyphens and punctuation', () => {
    for (const q of ['Do you have Wi-Fi?', 'Is there wifi.', 'wifi, please'])
      expect([q, block(ask(q).blocks, 'faq')?.id]).toEqual([q, 'faq-wifi']);
  });

  it('never takes a word inside another word for an answer', () => {
    for (const q of ['Do you have outdoor seating?', 'Do you sell sparkling water?'])
      expect([q, ask(q).log.answered]).toEqual([q, false]);
    expect(block(ask('What can I eat?').blocks, 'items')).toBeTruthy();
  });

  it('hands a question the graph cannot answer to staff instead of guessing', () => {
    const a = ask('Do you sell gift cards?');
    expect(block(a.blocks, 'handoff')).toBeTruthy();
    expect(a.log.answered).toBe(false);
  });

  it('drops a made-up item or a wrong price', () => {
    const fake: Block[] = [
      {
        kind: 'items',
        title: 'x',
        items: [
          {
            id: 'unicorn-cake',
            name: 'Unicorn cake',
            price: 1,
            blurb: '',
            diets: [],
            allergens: [],
          },
        ],
      },
      {
        kind: 'items',
        title: 'y',
        items: [
          {
            id: 'flat-white',
            name: 'Flat white',
            price: 2.5,
            blurb: '',
            diets: [],
            allergens: ['Milk'],
          },
        ],
      },
    ];
    const { ok, problems } = checkBlocks(graph, fake);
    expect(ok).toHaveLength(0);
    expect(problems).toHaveLength(2);
  });

  it('only suggests follow-ups it can answer', () => {
    for (const q of [
      "Anything vegan that's nut-free?",
      'Flat white vs chai',
      'Where can I park?',
      'book sat for 4',
    ]) {
      for (const next of block(ask(q).blocks, 'suggestions')?.items ?? []) {
        expect(planner.plan(next, { todayId: 'sat' }), `${q} -> ${next}`).toBeTruthy();
        expect(ask(next).log.answered, `${q} -> ${next}`).toBe(true);
      }
    }
  });

  it('marks every party size the planner understands, written out too', () => {
    const e = recognise(graph, 'Can I book a table for eight on Friday?');
    expect(e.map((x) => [x.type, x.text])).toEqual([
      ['people', 'eight'],
      ['day', 'Friday'],
    ]);
  });

  it('recognises the graph things in what is typed', () => {
    const e = recognise(graph, 'Book a vegan brunch for 4 on Saturday, no nuts, then a flat white');
    expect(e.map((x) => [x.type, x.nodeId ?? x.text])).toEqual([
      ['diet', 'vegan'],
      ['people', '4'],
      ['day', 'sat'],
      ['allergen', 'nuts'],
      ['item', 'flat-white'],
    ]);
  });
});
