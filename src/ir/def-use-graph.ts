import { type IRModule, type Slice } from '@hylo-lang/ir-core';
import { distanceColor } from '@hylo-lang/ir-core/view';

/** A node of a graph: a value, or an instruction defining nothing. */
export interface GraphNode {
  /** A unique identifier. */
  id: string;
  /** The zero-based line of the definition, or -1. */
  line: number;
  /** The zero-based column of the definition. */
  column: number;
  /** The text of the definition. */
  text: string;
  /** The signed distance from the slicing criterion. */
  distance: number;
  /** The color of `distance`. */
  color: string;
}

/** A def-use edge of a graph, from a definition to a use. */
export interface GraphEdge {
  from: string;
  to: string;
  /** The color of the use's distance. */
  color: string;
}

/** A slice as a graph. */
export interface DefUseGraph {
  /** The identifier of the slicing criterion's node. */
  criterion: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** Sent by the webview, which can draw graphs from then on. */
export interface Ready {
  type: 'ready';
}

/** Sent by the webview when the user clicks a node. */
export interface NodePicked {
  type: 'picked';
  line: number;
  column: number;
}

export type MessageFromGraph = Ready | NodePicked;

/** Returns the graph of `slice`, a slice of `module`. */
export function defUseGraph(module: IRModule, slice: Slice): DefUseGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  for (const m of slice.members) {
    nodes.set(m.value.name, {
      id: m.value.name,
      line: m.value.definition?.line ?? -1,
      column: m.value.definition?.start ?? 0,
      text: singleLine(module.definitionText(m.value)),
      distance: m.distance,
      color: distanceColor(m.distance)
    });
    for (const u of m.uses) {
      // Uses are in instructions, and those of a member are by other members.
      const instruction = u.instruction!;
      const result = instruction.result;
      const d =
        result === undefined ? m.distance + 1 : slice.distance.get(result)!;
      // An instruction defining nothing, such as a store, is a node of its own.
      const to = result?.name ?? `I${instruction.index}`;
      if (result === undefined && !nodes.has(to)) {
        nodes.set(to, {
          id: to,
          line: u.line,
          column: u.start,
          text: singleLine(instruction.text),
          distance: d,
          color: distanceColor(d)
        });
      }
      edges.push({ from: m.value.name, to, color: distanceColor(d) });
    }
  }
  return {
    criterion: slice.criterion.name,
    nodes: [...nodes.values()],
    edges
  };
}

/** Returns `s`, which may span several lines, on a single line. */
function singleLine(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ');
}
