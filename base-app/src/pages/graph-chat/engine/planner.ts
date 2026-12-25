import type { GraphStore } from './store';
import type { ToolCall } from './tools';

/* Turns a question into one tool call, or null when the graph cannot answer it.
   This demo uses plain keyword rules, so it costs nothing to run and behaves the same every time.
   A client build can swap in a model planner (same interface: it picks a tool and its arguments
   from the schema in tools.ts), with this keyword planner kept as the fallback. */
export interface Planner {
  plan(question: string, ctx: { todayId: string }): ToolCall | null;
}

export const ITEM_WORDS: [RegExp, string][] = [
  [/flat ?white/, 'flat-white'],
  [/oat latte|\boat\b|latte/, 'oat-latte'],
  [/chai/, 'chai'],
  [/cinnamon|\bbuns?\b/, 'cinnamon-bun'],
  [/banana/, 'banana-bread'],
  [/polenta|orange cake/, 'polenta-cake'],
  [/flapjack/, 'coconut-flapjack'],
  [/\bavo(cado)?\b/, 'avo-sourdough'],
  [/shakshuka/, 'shakshuka'],
  [/toastie/, 'toastie'],
  [/soup/, 'squash-soup'],
];

export const DAY_WORDS: [RegExp, string][] = [
  [/\bmon(day)?\b/, 'mon'],
  [/\btue(s|sday)?\b/, 'tue'],
  [/\bwed(nesday)?\b/, 'wed'],
  [/\bthu(rs|rsday)?\b/, 'thu'],
  [/\bfri(day)?\b/, 'fri'],
  [/\bsat(urday)?\b/, 'sat'],
  [/\bsun(day)?\b/, 'sun'],
];
const WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
};
/** A party size, in digits or a word. */
export const COUNT = `\\d+|${Object.keys(NUMBERS).join('|')}`;
const PEOPLE = new RegExp(`(?:for|of|party of|table for)\\s+(${COUNT})`);
export const DIET_WORDS: [RegExp, string][] = [
  [/vegan|plant[- ]based/i, 'vegan'],
  [/vegetarian|veggie/i, 'vegetarian'],
  [/gluten[- ]free|coeliac|celiac/i, 'gluten-free'],
  [/dairy[- ]free|lactose/i, 'dairy-free'],
];

function itemsIn(q: string): string[] {
  const found: { id: string; at: number }[] = [];
  for (const [re, id] of ITEM_WORDS) {
    const m = q.match(re);
    if (m && m.index !== undefined && !found.some((f) => f.id === id))
      found.push({ id, at: m.index });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.id);
}

function dayIn(q: string, todayId: string): string {
  for (const [re, id] of DAY_WORDS) if (re.test(q)) return id;
  if (/tomorrow/.test(q)) return WEEK[(WEEK.indexOf(todayId) + 1) % 7] ?? todayId;
  return todayId;
}

function peopleIn(q: string): number {
  const m = q.match(PEOPLE);
  if (!m) return 2;
  const word = m[1] ?? '';
  return Number(word) || NUMBERS[word] || 2;
}

export class KeywordPlanner implements Planner {
  private readonly g: GraphStore;
  constructor(g: GraphStore) {
    this.g = g;
  }

  plan(raw: string, ctx: { todayId: string }): ToolCall | null {
    const q = ` ${raw.toLowerCase().replace(/[’']/g, '').replace(/-/g, ' ')} `;
    const items = itemsIn(q);

    if (/\bbook|reserve|\btable\b/.test(q)) {
      return { tool: 'free_slots', args: { dayId: dayIn(q, ctx.todayId), people: peopleIn(q) } };
    }
    if (items.length >= 1 && /go(es)? with|pair|have with|alongside/.test(q)) {
      return { tool: 'pairs_with', args: { id: items[0] ?? '' } };
    }
    if (items.length >= 2) {
      const focus = /strong|kick|caffeine|buzz/.test(q)
        ? 'Strength'
        : /cheap|price|cost|expensive/.test(q)
          ? 'Price'
          : /allerg|contain/.test(q)
            ? 'Contains'
            : undefined;
      return {
        tool: 'compare_items',
        args: { ids: items.slice(0, 3), ...(focus ? { focus } : {}) },
      };
    }
    if (/\bopen|clos(e|ed|ing)|hours|what time/.test(q)) {
      return { tool: 'opening_hours', args: { todayId: ctx.todayId } };
    }
    const words = q.replace(/[^\p{L}\p{N}]+/gu, ' ');
    for (const f of this.g.ofType('faq')) {
      const keywords = String(f.props.keywords).split(' ');
      if (keywords.some((k) => words.includes(` ${k.replace(/-/g, ' ')} `))) {
        return { tool: 'faq', args: { id: f.id } };
      }
    }
    if (/where|\bpark|station|directions|address|find you|get there/.test(q)) {
      return { tool: 'location', args: {} };
    }

    const diets: string[] = [];
    for (const [re, id] of DIET_WORDS) {
      // vegan is already vegetarian
      if (re.test(q) && !(id === 'vegetarian' && diets.includes('vegan'))) diets.push(id);
    }
    const without: string[] = [];
    if (/nut free|no nuts|without nuts|nut allergy|nuts?\b.*allerg|allerg.*\bnuts?\b/.test(q))
      without.push('nuts');
    if (/egg free|no eggs?|without eggs?|egg allergy/.test(q)) without.push('egg');
    if (/sesame/.test(q)) without.push('sesame');
    let category: string | undefined;
    if (/cake|bake|sweet|treat|pastr/.test(q)) category = 'bakes';
    else if (/brunch|lunch|breakfast|\beat|food|hungry/.test(q)) category = 'brunch';
    else if (/coffee|drink|tea\b/.test(q)) category = 'coffee';
    if (diets.length || without.length || category || /menu/.test(q)) {
      return { tool: 'find_items', args: { diets, without, category } };
    }
    return null;
  }
}
