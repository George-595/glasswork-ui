/* The answer format: a list of UI blocks, never free text alone. The screen draws each block with
   a kit component (../ui/Blocks.tsx). In a client build a model may help choose the blocks, so
   every block is checked against the graph before it is shown (check.ts). */

export interface ItemCard {
  id: string;
  name: string;
  price: number;
  blurb: string;
  category: string;
  diets: string[];
  allergens: string[];
}

export type Block =
  | { kind: 'text'; text: string }
  | { kind: 'items'; title: string; items: ItemCard[] }
  | {
      kind: 'compare';
      title: string;
      rows: string[];
      columns: { id: string; name: string; values: string[] }[];
      /** The full card for each item, for its own tab. */
      cards: ItemCard[];
      /** The row the question was about, drawn highlighted. */
      highlight?: number;
    }
  | {
      kind: 'slots';
      dayId: string;
      day: string;
      people: number;
      slots: { id: string; time: string; seats: number }[];
    }
  | {
      kind: 'hours';
      days: {
        id: string;
        label: string;
        open: boolean;
        from?: string;
        to?: string;
        today: boolean;
      }[];
    }
  | {
      kind: 'map';
      places: {
        id: string;
        label: string;
        x: number;
        y: number;
        note?: string;
        walk?: number;
        main: boolean;
      }[];
      address: string;
    }
  | { kind: 'faq'; id: string; title: string; answer: string }
  | { kind: 'handoff'; reason: string; phone: string; email: string }
  | { kind: 'suggestions'; items: string[] };
