/* The knowledge graph's shape. Every fact the assistant states is a node or an edge here, so an
   answer can always show where it came from. In production the same shape lives in two Postgres
   tables (nodes, edges); see ../../ARCHITECTURE.md. */

export type NodeType =
  | 'business'
  | 'category'
  | 'item'
  | 'allergen'
  | 'diet'
  | 'day'
  | 'slot'
  | 'place'
  | 'faq'
  | 'event';

export type EdgeType =
  | 'IN_CATEGORY' // item -> category
  | 'CONTAINS' // item -> allergen
  | 'SUITS' // item -> diet
  | 'PAIRS_WITH' // item -> item
  | 'OPEN_ON' // business -> day
  | 'HAS_SLOT' // day -> slot
  | 'LOCATED_AT' // business -> place
  | 'NEAR' // place -> place
  | 'ANSWERS' // faq -> business
  | 'HELD_ON'; // event -> day

export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  /** Plain facts about the node, all shown as written. */
  props: Readonly<Record<string, string | number | boolean>>;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: EdgeType;
  props?: Readonly<Record<string, string | number | boolean>>;
}

/** What a query touched, for the "how I found this" view and the audit log. */
export interface Trace {
  query: string;
  nodes: string[];
  edges: GraphEdge[];
}
