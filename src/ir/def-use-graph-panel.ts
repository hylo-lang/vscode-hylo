import * as vscode from 'vscode';
import type { IRModule, Slice } from '@hylo-lang/ir-core';
import { distanceColor } from './distance-colors';

/** A node of the graph sent to the webview: a value, or an instruction defining nothing. */
interface GraphNode {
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

/** A def-use edge of the graph sent to the webview, from a definition to a use. */
interface GraphEdge {
  from: string;
  to: string;
  /** The color of the use's distance. */
  color: string;
}

/** A panel beside the editor drawing a slice as a layered graph. */
export class DefUseGraphPanel implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;

  /** The document whose slice is shown, if any. */
  private document: vscode.TextDocument | undefined;

  /** Creates and opens a panel, calling `onClose` when the user closes it. */
  constructor(onClose: () => void) {
    this.panel = vscode.window.createWebviewPanel(
      'hylo.defUseGraph',
      'Def-use graph',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.panel.webview.html = html(nonce());
    this.panel.onDidDispose(onClose);
    this.panel.webview.onDidReceiveMessage(
      (m: { line: number; column: number }) => this.select(m.line, m.column)
    );
  }

  /** Brings the panel to the front without taking focus. */
  reveal() {
    this.panel.reveal(vscode.ViewColumn.Beside, true);
  }

  /** Draws `slice`, a slice of `module`, the parsed form of `document`. */
  show(document: vscode.TextDocument, module: IRModule, slice: Slice) {
    this.document = document;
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
        const result = u.instruction?.result;
        const d =
          result === undefined ? m.distance + 1 : slice.distance.get(result);
        if (d === undefined || u.instruction === undefined) {
          continue;
        }
        // An instruction defining nothing, such as a store, is a node of its own.
        const to = result?.name ?? `I${u.instruction.index}`;
        if (result === undefined && !nodes.has(to)) {
          nodes.set(to, {
            id: to,
            line: u.line,
            column: u.start,
            text: singleLine(u.instruction.text),
            distance: d,
            color: distanceColor(d)
          });
        }
        edges.push({ from: m.value.name, to, color: distanceColor(d) });
      }
    }
    this.panel.webview.postMessage({
      criterion: slice.criterion.name,
      nodes: [...nodes.values()],
      edges
    });
  }

  /** Erases the graph if it is of `document`, whose slice is not shown anymore. */
  clear(document: vscode.TextDocument) {
    if (this.document === document) {
      this.document = undefined;
      this.panel.webview.postMessage({ criterion: '', nodes: [], edges: [] });
    }
  }

  /** Selects column `column` of line `line` in an editor showing the slice's document. */
  private select(line: number, column: number) {
    const doc = this.document;
    if (doc === undefined || line < 0) {
      return;
    }
    const viewColumn = vscode.window.visibleTextEditors.find(
      (e) => e.document === doc
    )?.viewColumn;
    const p = new vscode.Position(line, column);
    vscode.window
      .showTextDocument(doc, {
        viewColumn: viewColumn ?? vscode.ViewColumn.One
      })
      .then((e) => {
        e.selection = new vscode.Selection(p, p);
        e.revealRange(
          new vscode.Range(p, p),
          vscode.TextEditorRevealType.InCenterIfOutsideViewport
        );
      });
  }

  dispose() {
    this.panel.dispose();
  }
}

/** Returns `s`, which may span several lines, on a single line. */
function singleLine(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ');
}

/** Returns a random nonce for the content security policy. */
function nonce(): string {
  const chars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from({ length: 32 }, () =>
    chars.charAt(Math.floor(Math.random() * chars.length))
  ).join('');
}

/** Returns the HTML of the webview, whose script carries nonce `n`. */
function html(n: string): string {
  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${n}';">
<style>
  body { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-foreground); padding: 8px 12px; }
  #hint { font-family: var(--vscode-font-family); color: var(--vscode-descriptionForeground); }
  .node rect { cursor: pointer; }
  .node .backdrop { fill: var(--vscode-editor-background); }
  .node:hover rect:not(.backdrop) { stroke-width: 2.5; }
  .node text { fill: var(--vscode-editor-foreground); font-size: 11.5px; pointer-events: none; }
  .node .line { fill: var(--vscode-editorLineNumber-foreground); }
  .layer { font-family: var(--vscode-font-family); font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
</style>
</head>
<body>
<p id="hint">Double-click a register to show its use-def chain.</p>
<svg id="graph"></svg>
<script nonce="${n}">
const vscode = acquireVsCodeApi();
const svg = document.getElementById('graph');
const ARROW = 9, CHAR = 6.9, NODE_H = 24, GAP = 12, LAYER_GAP = 34, PAD_X = 10, MIN_CHARS = 16, MAX_CHARS = 40;

function el(name, attrs, parent) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.appendChild(e);
  return e;
}

function layerName(d) {
  return d === 0 ? 'slicing criterion' : (d < 0 ? 'backward slice · ' : 'forward slice · ') + Math.abs(d);
}

function draw(g) {
  svg.innerHTML = '';
  document.getElementById('hint').hidden = g.nodes.length > 0;
  const defs = el('defs', {}, svg);
  for (const c of new Set(g.edges.map((e) => e.color))) {
    // The edge ends at the arrowhead's base, so the stroke never shows past the tip.
    const m = el('marker', { id: 'a' + c.slice(1), viewBox: '0 0 10 10', refX: 1.5, refY: 5, markerWidth: ARROW, markerHeight: ARROW, markerUnits: 'userSpaceOnUse', orient: 'auto' }, defs);
    el('path', { d: 'M0 1.2L10 5L0 8.8L2.6 5Z', fill: c }, m);
  }

  // One row per distance, so that edges never pass through a node of their own layer. Long
  // labels are shortened until the row fits, and a row that still does not fit scrolls.
  const available = Math.max(320, document.body.clientWidth - 24);
  const layers = new Map();
  for (const n of g.nodes) layers.set(n.distance, [...(layers.get(n.distance) || []), n]);
  const rows = [...layers.keys()].sort((a, b) => a - b).map((d) => {
    const nodes = layers.get(d).sort((a, b) => a.line - b.line).map((n) => {
      const label = (n.line >= 0 ? 'L' + (n.line + 1) + '  ' : '') + n.text;
      return { n, label, chars: Math.min(label.length, MAX_CHARS) };
    });
    const padding = (2 * PAD_X + GAP) * nodes.length - GAP;
    let cap = MAX_CHARS;
    while (cap > MIN_CHARS && nodes.reduce((s, r) => s + Math.min(r.chars, cap), 0) * CHAR + padding > available) cap--;
    for (const r of nodes) {
      r.chars = Math.min(r.chars, cap);
      r.shown = r.label.length > r.chars ? r.label.slice(0, r.chars - 1) + '…' : r.label;
      r.w = r.chars * CHAR + 2 * PAD_X;
    }
    return { d, nodes, w: nodes.reduce((s, r) => s + r.w, 0) + GAP * (nodes.length - 1) };
  });
  const width = Math.max(available, ...rows.map((r) => r.w));
  const pos = new Map();
  let y = 4;
  for (const row of rows) {
    el('text', { x: 0, y: y + 9, class: 'layer', fill: row.nodes[0].n.color }, svg).textContent = layerName(row.d);
    y += 14;
    let x = (width - row.w) / 2;
    for (const r of row.nodes) { pos.set(r.n.id, { ...r, x, y }); x += r.w + GAP; }
    y += NODE_H + LAYER_GAP;
  }
  svg.setAttribute('width', width);
  svg.setAttribute('height', y);

  const edges = el('g', {}, svg);
  for (const e of g.edges) {
    const a = pos.get(e.from), b = pos.get(e.to);
    if (!a || !b) continue;
    let d;
    if (b.y > a.y) {
      // A short straight run into the arrowhead keeps it aligned with the edge.
      const x1 = a.x + a.w / 2, y1 = a.y + NODE_H, x2 = b.x + b.w / 2, end = b.y - ARROW + 1, straight = end - 5;
      const k = Math.max(12, (straight - y1) / 2);
      d = 'M' + x1 + ' ' + y1 + 'C' + x1 + ' ' + (y1 + k) + ' ' + x2 + ' ' + (straight - k) + ' ' + x2 + ' ' + straight + 'L' + x2 + ' ' + end;
    } else {
      const sx = a.x + a.w, sy = a.y + NODE_H / 2, ty = b.y + NODE_H / 2, end = b.x + b.w + ARROW - 1;
      const bulge = Math.max(sx, b.x + b.w) + 30;
      d = 'M' + sx + ' ' + sy + 'C' + bulge + ' ' + sy + ' ' + bulge + ' ' + ty + ' ' + (end + 5) + ' ' + ty + 'L' + end + ' ' + ty;
    }
    const criterion = e.from === g.criterion || e.to === g.criterion;
    el('path', { d, fill: 'none', stroke: e.color, 'stroke-width': criterion ? 2 : 1.4, 'stroke-linecap': 'round', 'marker-end': 'url(#a' + e.color.slice(1) + ')' }, edges);
  }

  for (const { n, x, y, w, label, shown } of pos.values()) {
    const node = el('g', { class: 'node', transform: 'translate(' + x + ',' + y + ')' }, svg);
    // An opaque box under the tinted one hides the edges passing behind the node.
    el('rect', { width: w, height: NODE_H, rx: 4, class: 'backdrop' }, node);
    el('rect', { width: w, height: NODE_H, rx: 4, stroke: n.color, fill: n.color + '1f', 'stroke-width': n.id === g.criterion ? 2.5 : 1.5 }, node);
    const t = el('text', { x: PAD_X, y: 16 }, node);
    const m = /^(L\\d+\\s+)(.*)$/.exec(shown);
    el('tspan', { class: 'line' }, t).textContent = m ? m[1] : '';
    el('tspan', {}, t).textContent = m ? m[2] : shown;
    if (shown !== label) el('title', {}, node).textContent = label;
    node.addEventListener('click', () => vscode.postMessage({ line: n.line, column: n.column }));
  }
}

let last;
window.addEventListener('message', (e) => { last = e.data; draw(last); });
window.addEventListener('resize', () => { if (last) draw(last); });
</script>
</body>
</html>`;
}
