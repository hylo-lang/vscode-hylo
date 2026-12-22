// Draws a def-use graph in the webview of `DefUseGraphPanel`.

import type {
  DefUseGraph,
  GraphNode,
  MessageFromGraph
} from '../ir/def-use-graph';
import { vscode } from './vscode';

/** The length of an arrowhead. */
const arrow = 9;
/** The width of a character. */
const characterWidth = 6.9;
const nodeHeight = 24;
/** The space between two nodes of a layer. */
const gap = 12;
/** The space between two layers. */
const layerGap = 34;
/** The space around the text of a node. */
const padding = 10;
const minCharacters = 16;
const maxCharacters = 40;

/** A node with its place in the drawing. */
interface PlacedNode {
  node: GraphNode;
  /** The whole text of the node. */
  label: string;
  /** The characters of `label` shown. */
  shown: string;
  x: number;
  y: number;
  width: number;
}

const svg = document.querySelector<SVGSVGElement>('#graph')!;
const hint = document.querySelector<HTMLElement>('#hint')!;

/** Adds an element with `attributes` to `parent` and returns it. */
function add(
  parent: Element,
  name: string,
  attributes: Record<string, string | number> = {},
  text = ''
): Element {
  const e = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attributes)) {
    e.setAttribute(k, String(v));
  }
  e.textContent = text;
  parent.append(e);
  return e;
}

/** Returns the title of the layer of nodes at signed distance `d`. */
function layerName(d: number): string {
  if (d === 0) {
    return 'slicing criterion';
  }
  return `${d < 0 ? 'backward' : 'forward'} slice · ${Math.abs(d)}`;
}

/** Returns the identifier of the arrowhead colored `color`. */
const markerID = (color: string) => `arrow-${color.slice(1)}`;

/** Returns the nodes at one distance from left to right, placed in a row as wide as `available` if they fit. */
function layOutRow(nodes: GraphNode[], available: number): PlacedNode[] {
  const labels = nodes
    .sort((a, b) => a.line - b.line)
    .map((node) => ({
      node,
      label: (node.line >= 0 ? `L${node.line + 1}  ` : '') + node.text
    }));
  // Shorten long labels until the row fits; a row that still does not fit scrolls.
  const free = available - (2 * padding + gap) * nodes.length + gap;
  const width = (limit: number) =>
    labels.reduce((s, l) => s + Math.min(l.label.length, limit), 0) *
    characterWidth;
  let limit = maxCharacters;
  while (limit > minCharacters && width(limit) > free) {
    limit--;
  }
  let x = 0;
  return labels.map(({ node, label }) => {
    const shown =
      label.length > limit ? label.slice(0, limit - 1) + '…' : label;
    const p = {
      node,
      label,
      shown,
      x,
      y: 0,
      width: shown.length * characterWidth + 2 * padding
    };
    x += p.width + gap;
    return p;
  });
}

/** Returns the path of an edge from `a` to `b`, which ends at the base of its arrowhead. */
function edgePath(a: PlacedNode, b: PlacedNode): string {
  if (b.y > a.y) {
    // A short straight run into the arrowhead keeps it aligned with the edge.
    const x1 = a.x + a.width / 2;
    const y1 = a.y + nodeHeight;
    const x2 = b.x + b.width / 2;
    const end = b.y - arrow + 1;
    const straight = end - 5;
    const k = Math.max(12, (straight - y1) / 2);
    return `M${x1} ${y1}C${x1} ${y1 + k} ${x2} ${straight - k} ${x2} ${straight}L${x2} ${end}`;
  } else {
    const x1 = a.x + a.width;
    const y1 = a.y + nodeHeight / 2;
    const y2 = b.y + nodeHeight / 2;
    const end = b.x + b.width + arrow - 1;
    const bulge = Math.max(x1, b.x + b.width) + 30;
    return `M${x1} ${y1}C${bulge} ${y1} ${bulge} ${y2} ${end + 5} ${y2}L${end} ${y2}`;
  }
}

/** Replaces the drawing by one of `g`, or by a hint if it is empty. */
function draw(g: DefUseGraph) {
  svg.replaceChildren();
  hint.hidden = g.nodes.length > 0;

  const definitions = add(svg, 'defs');
  for (const color of new Set(g.edges.map((e) => e.color))) {
    // The edge ends at the arrowhead's base, so the stroke never shows past the tip.
    const marker = add(definitions, 'marker', {
      id: markerID(color),
      viewBox: '0 0 10 10',
      refX: 1.5,
      refY: 5,
      markerWidth: arrow,
      markerHeight: arrow,
      markerUnits: 'userSpaceOnUse',
      orient: 'auto'
    });
    add(marker, 'path', { d: 'M0 1.2L10 5L0 8.8L2.6 5Z', fill: color });
  }

  // One row per distance, so that edges never pass through a node of their own layer.
  const layers = new Map<number, GraphNode[]>();
  for (const n of g.nodes) {
    layers.set(n.distance, [...(layers.get(n.distance) ?? []), n]);
  }
  const available = Math.max(320, document.body.clientWidth - 24);
  const rows = [...layers]
    .sort(([a], [b]) => a - b)
    .map(([distance, nodes]) => {
      const row = layOutRow(nodes, available);
      const last = row[row.length - 1]!;
      return { distance, nodes: row, width: last.x + last.width };
    });
  const width = Math.max(available, ...rows.map((r) => r.width));
  const placed = new Map<string, PlacedNode>();
  let y = 4;
  for (const row of rows) {
    add(
      svg,
      'text',
      { x: 0, y: y + 9, class: 'layer', fill: row.nodes[0]!.node.color },
      layerName(row.distance)
    );
    y += 14;
    for (const p of row.nodes) {
      placed.set(p.node.id, { ...p, x: p.x + (width - row.width) / 2, y });
    }
    y += nodeHeight + layerGap;
  }
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(y));

  const edges = add(svg, 'g');
  for (const e of g.edges) {
    const from = placed.get(e.from);
    const to = placed.get(e.to);
    if (from !== undefined && to !== undefined) {
      add(edges, 'path', {
        d: edgePath(from, to),
        fill: 'none',
        stroke: e.color,
        'stroke-width': [e.from, e.to].includes(g.criterion) ? 2 : 1.4,
        'stroke-linecap': 'round',
        'marker-end': `url(#${markerID(e.color)})`
      });
    }
  }
  for (const p of placed.values()) {
    drawNode(p, p.node.id === g.criterion);
  }
}

/** Draws `p`, emphasized if it is the slicing criterion. */
function drawNode(p: PlacedNode, isCriterion: boolean) {
  const { node, label, shown, x, y, width } = p;
  const group = add(svg, 'g', {
    class: 'node',
    transform: `translate(${x},${y})`
  });
  const box = { width, height: nodeHeight, rx: 4 };
  // An opaque box under the tinted one hides the edges passing behind the node.
  add(group, 'rect', { ...box, class: 'backdrop' });
  add(group, 'rect', {
    ...box,
    stroke: node.color,
    fill: `${node.color}1f`,
    'stroke-width': isCriterion ? 2.5 : 1.5
  });
  const text = add(group, 'text', { x: padding, y: 16 });
  const lineNumber = /^L\d+ +/.exec(shown)?.[0] ?? '';
  add(text, 'tspan', { class: 'line' }, lineNumber);
  add(text, 'tspan', {}, shown.slice(lineNumber.length));
  if (shown !== label) {
    add(group, 'title', {}, label);
  }
  group.addEventListener('click', () =>
    post({ type: 'picked', line: node.line, column: node.column })
  );
}

function post(message: MessageFromGraph) {
  vscode.postMessage(message);
}

let last: DefUseGraph = { criterion: '', nodes: [], edges: [] };
window.addEventListener('message', (e: MessageEvent<DefUseGraph>) => {
  last = e.data;
  draw(last);
});
window.addEventListener('resize', () => draw(last));
post({ type: 'ready' });
