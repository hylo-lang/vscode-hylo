import * as vscode from 'vscode';
import type { IRModule, Slice } from '@hylo-lang/ir-core';
import { getNonce } from '../implicit-context-view-provider';
import {
  defUseGraph,
  type DefUseGraph,
  type MessageFromGraph
} from './def-use-graph';

/** A panel beside the editor drawing a slice as a layered graph. */
export class DefUseGraphPanel implements vscode.Disposable {
  private readonly panel: vscode.WebviewPanel;

  /** The document whose slice is shown, if any. */
  private document: vscode.TextDocument | undefined;

  /** The graph shown. */
  private graph: DefUseGraph = empty;

  /**
   * Creates and opens a panel of the extension in `extensionDirectory`, calling `onClose` when the
   * user closes it.
   */
  constructor(extensionDirectory: vscode.Uri, onClose: () => void) {
    this.panel = vscode.window.createWebviewPanel(
      'hylo.defUseGraph',
      'Def-use graph',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, retainContextWhenHidden: true }
    );
    this.panel.webview.onDidReceiveMessage((m: MessageFromGraph) => {
      switch (m.type) {
        case 'ready':
          this.send();
          break;
        case 'picked':
          this.select(m.line, m.column);
          break;
      }
    });
    this.panel.onDidDispose(onClose);
    const script = vscode.Uri.joinPath(
      extensionDirectory,
      'out/def-use-graph.js'
    );
    this.panel.webview.html = html(
      this.panel.webview.asWebviewUri(script),
      getNonce()
    );
  }

  /** Brings the panel to the front without taking focus. */
  reveal() {
    this.panel.reveal(vscode.ViewColumn.Beside, true);
  }

  /** Draws `slice`, a slice of `module`, the parsed form of `document`. */
  show(document: vscode.TextDocument, module: IRModule, slice: Slice) {
    this.document = document;
    this.graph = defUseGraph(module, slice);
    this.send();
  }

  /** Erases the graph if it is of `document`, whose slice is not shown anymore. */
  clear(document: vscode.TextDocument) {
    if (this.document === document) {
      this.document = undefined;
      this.graph = empty;
      this.send();
    }
  }

  /** Sends the graph to the webview, which ignores it until it is ready. */
  private send() {
    this.panel.webview.postMessage(this.graph);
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

/** The graph of no slice. */
const empty: DefUseGraph = { criterion: '', nodes: [], edges: [] };

/** Returns the HTML of the webview, whose script is at `script` and carries `nonce`. */
function html(script: vscode.Uri, nonce: string): string {
  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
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
<script nonce="${nonce}" src="${script}" type="module"></script>
</body>
</html>`;
}
