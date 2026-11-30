import { DAY_WORDS, ITEM_WORDS } from './planner';
import type { GraphStore } from './store';
import type { NodeType } from './types';

/* Finds the graph's own things in what the customer types (menu items, days, diets, allergens,
   party size), so the input can show them as they type and the question can be echoed with them
   marked. It uses the same words the planner reads, so what is highlighted is what is understood. */
export interface Entity {
  start: number;
  end: number;
  text: string;
  nodeId: string | null;
  type: NodeType | 'people';
  label: string;
}

const DIET_WORDS: [RegExp, string][] = [
  [/vegan|plant[- ]based/i, 'vegan'],
  [/vegetarian|veggie/i, 'vegetarian'],
  [/gluten[- ]free|coeliac|celiac/i, 'gluten-free'],
  [/dairy[- ]free|lactose/i, 'dairy-free'],
];
const ALLERGEN_WORDS: [RegExp, string][] = [
  [/nut[- ]free|\bnuts?\b/i, 'nuts'],
  [/\beggs?\b/i, 'egg'],
  [/sesame/i, 'sesame'],
];

export function recognise(g: GraphStore, text: string): Entity[] {
  const found: Entity[] = [];
  const add = (re: RegExp, nodeId: string | null, type: Entity['type'], label?: string) => {
    const m = new RegExp(re.source, re.flags.includes('i') ? re.flags : `${re.flags}i`).exec(text);
    if (!m || m.index === undefined || m[0].trim() === '') return;
    const start = m.index;
    const end = start + m[0].length;
    if (found.some((f) => start < f.end && end > f.start)) return;
    found.push({
      start,
      end,
      text: m[0],
      nodeId,
      type,
      label: label ?? g.node(nodeId ?? '')?.label ?? m[0],
    });
  };
  for (const [re, id] of ITEM_WORDS) add(re, id, 'item');
  for (const [re, id] of DAY_WORDS) add(re, id, 'day');
  for (const [re, id] of DIET_WORDS) add(re, id, 'diet');
  for (const [re, id] of ALLERGEN_WORDS) add(re, id, 'allergen');
  const people = /\b(?:for|of)\s+(\d+|two|three|four|five|six)\b/i.exec(text);
  const count = people?.[1];
  if (people && count) {
    const start = people.index + people[0].length - count.length;
    found.push({
      start,
      end: start + count.length,
      text: count,
      nodeId: null,
      type: 'people',
      label: `${count} people`,
    });
  }
  return found.sort((a, b) => a.start - b.start);
}
