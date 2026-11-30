import type { EdgeType, GraphEdge, GraphNode, NodeType } from './types';

/* Read access to a graph. The demo keeps it in memory; a client build implements the same
   interface over Postgres (nodes and edges tables, a recursive CTE for paths), so nothing above
   this file changes when the storage does. */
export interface GraphStore {
  node(id: string): GraphNode | undefined;
  ofType(type: NodeType): GraphNode[];
  /** Nodes reached from `id` along edges of `type`, with the edges used. */
  out(id: string, type: EdgeType): { node: GraphNode; edge: GraphEdge }[];
  /** Nodes that point at `id` along edges of `type`. */
  in(id: string, type: EdgeType): { node: GraphNode; edge: GraphEdge }[];
}

export class MemoryGraphStore implements GraphStore {
  private readonly byId = new Map<string, GraphNode>();
  private readonly edges: readonly GraphEdge[];

  constructor(nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
    this.edges = edges;
    for (const n of nodes) {
      if (this.byId.has(n.id)) throw new Error(`duplicate node ${n.id}`);
      this.byId.set(n.id, n);
    }
    for (const e of edges) {
      if (!this.byId.has(e.from) || !this.byId.has(e.to)) {
        throw new Error(`edge ${e.from} -${e.type}-> ${e.to} points at a missing node`);
      }
    }
  }

  node(id: string) {
    return this.byId.get(id);
  }

  ofType(type: NodeType) {
    return [...this.byId.values()].filter((n) => n.type === type);
  }

  out(id: string, type: EdgeType) {
    return this.edges
      .filter((e) => e.from === id && e.type === type)
      .map((edge) => ({ node: this.byId.get(edge.to) as GraphNode, edge }));
  }

  in(id: string, type: EdgeType) {
    return this.edges
      .filter((e) => e.to === id && e.type === type)
      .map((edge) => ({ node: this.byId.get(edge.from) as GraphNode, edge }));
  }
}
