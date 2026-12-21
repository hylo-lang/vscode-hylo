import * as vscode from 'vscode';
import { Dialect, IRModule, IRValue, Slice, definitionText, hyloIR, llvmIR } from './ir-model';
import { SliceDecorations } from './slice-decorations';
import { DefUseGraphPanel } from './def-use-graph-panel';

/** The dialect of each IR language, by language identifier. */
const dialects = new Map<string, Dialect>([
  ['hylo-ir-expected', hyloIR],
  ['hylo-ir-observed', hyloIR],
  ['llvm-ir-expected', llvmIR],
  ['llvm-ir-observed', llvmIR]
]);

/** The context key that is `true` iff the active editor shows a slice. */
const sliceShownKey = 'hylo.ir.defUseChainShown';

/**
 * The def-use inspection of IR editors: the slice of a value picked by double-clicking it, which
 * stays while the cursor moves until Escape clears it, and the navigation providers of IR values.
 */
export class DefUseController implements vscode.Disposable {
  /** The parsed documents, by URI, with the version parsed. */
  private readonly modules = new Map<string, { version: number; module: IRModule }>();

  /** The slice shown in each document, by URI. */
  private readonly slices = new Map<string, Slice>();

  /** The decorations showing slices. */
  private readonly decorations = new SliceDecorations();

  /** The graph panel, if open. */
  private graph: DefUseGraphPanel | undefined;

  /** The resources to dispose with this instance. */
  private readonly subscriptions: vscode.Disposable[];

  /** Creates an instance, which starts observing editors. */
  constructor() {
    const selector = [...dialects.keys()].map((language) => ({ language }));
    this.subscriptions = [
      this.decorations,
      vscode.window.onDidChangeTextEditorSelection((e) => {
        if (e.kind === vscode.TextEditorSelectionChangeKind.Mouse) {
          this.pickAtSelection(e.textEditor);
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.redraw()),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateContext()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (this.slices.delete(e.document.uri.toString())) {
          this.redraw();
          this.updateContext();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('editor')) {
          this.redraw();
        }
      }),
      vscode.commands.registerCommand('hylo.ir.showDefUseGraph', () => this.showGraph()),
      vscode.commands.registerTextEditorCommand('hylo.ir.showDefUseChain', (e) => {
        const p = e.selection.active;
        const o = this.module(e.document)?.occurrence(p.line, p.character);
        if (o !== undefined) {
          this.show(e, new Slice(o.value, o));
        }
      }),
      vscode.commands.registerTextEditorCommand('hylo.ir.clearDefUseChain', (e) => {
        this.show(e, undefined);
        // Escape also cancels the selection, which the binding of this command shadows.
        e.selection = new vscode.Selection(e.selection.active, e.selection.active);
      }),
      vscode.languages.registerDefinitionProvider(selector, {
        provideDefinition: (doc, pos) => {
          const def = this.valueAt(doc, pos)?.definition;
          return def ? new vscode.Location(doc.uri, toRange(def.span)) : undefined;
        }
      }),
      vscode.languages.registerReferenceProvider(selector, {
        provideReferences: (doc, pos, context) => {
          const v = this.valueAt(doc, pos);
          const all = v?.definition && context.includeDeclaration ? [v.definition, ...v.uses] : (v?.uses ?? []);
          return all.map((o) => new vscode.Location(doc.uri, toRange(o.span)));
        }
      }),
      vscode.languages.registerHoverProvider(selector, {
        provideHover: (doc, pos) => {
          const v = this.valueAt(doc, pos);
          if (v === undefined) {
            return undefined;
          }
          const md = new vscode.MarkdownString().appendCodeblock(definitionText(v), doc.languageId);
          return new vscode.Hover(md.appendMarkdown(`${v.uses.length} use${v.uses.length === 1 ? '' : 's'}`));
        }
      })
    ];
    this.redraw();
  }

  /** Returns the parsed form of `doc`, if it is IR, parsing it if it changed since last parsed. */
  private module(doc: vscode.TextDocument): IRModule | undefined {
    const dialect = dialects.get(doc.languageId);
    if (dialect === undefined) {
      return undefined;
    }
    const key = doc.uri.toString();
    const cached = this.modules.get(key);
    if (cached?.version === doc.version) {
      return cached.module;
    }
    const module = new IRModule(doc.getText(), dialect);
    this.modules.set(key, { version: doc.version, module });
    return module;
  }

  /** Returns the value named at `pos` in `doc`, if any. */
  private valueAt(doc: vscode.TextDocument, pos: vscode.Position): IRValue | undefined {
    return this.module(doc)?.occurrence(pos.line, pos.character)?.value;
  }

  /**
   * Shows the slice of the value whose name contains the selection of `editor`, if any, as a
   * double click selects a name; otherwise leaves the slice unchanged.
   */
  private pickAtSelection(editor: vscode.TextEditor) {
    const s = editor.selection;
    if (s.isEmpty || editor.selections.length > 1) {
      return;
    }
    const o = this.module(editor.document)?.occurrence(s.start.line, s.start.character);
    if (o !== undefined && s.end.line === o.span.line && s.end.character <= o.span.end) {
      this.show(editor, new Slice(o.value, o));
    }
  }

  /** Shows `slice` in `editor` and the graph panel, or clears the slice if it is undefined. */
  private show(editor: vscode.TextEditor, slice: Slice | undefined) {
    const key = editor.document.uri.toString();
    if (slice === undefined) {
      this.slices.delete(key);
    } else {
      this.slices.set(key, slice);
      this.graph?.show(editor.document, slice);
    }
    this.decorations.show(editor, slice);
    this.updateContext();
  }

  /** Sets the context key telling whether the active editor shows a slice. */
  private updateContext() {
    const doc = vscode.window.activeTextEditor?.document;
    const shown = doc !== undefined && this.slices.has(doc.uri.toString());
    vscode.commands.executeCommand('setContext', sliceShownKey, shown);
  }

  /** Redraws every visible IR editor. */
  private redraw() {
    for (const e of vscode.window.visibleTextEditors) {
      if (dialects.has(e.document.languageId)) {
        this.decorations.show(e, this.slices.get(e.document.uri.toString()));
      }
    }
  }

  /** Opens the graph panel beside the active editor, or brings it to the front. */
  private showGraph() {
    if (this.graph === undefined) {
      this.graph = new DefUseGraphPanel(() => {
        this.graph = undefined;
      });
    } else {
      this.graph.reveal();
    }
    const doc = vscode.window.activeTextEditor?.document;
    const slice = doc ? this.slices.get(doc.uri.toString()) : undefined;
    if (doc !== undefined && slice !== undefined) {
      this.graph.show(doc, slice);
    }
  }

  dispose() {
    for (const e of vscode.window.visibleTextEditors) {
      this.decorations.clear(e);
    }
    this.graph?.dispose();
    for (const s of this.subscriptions) {
      s.dispose();
    }
  }
}

/** Returns the editor range of `s`. */
function toRange(s: { line: number; start: number; end: number }): vscode.Range {
  return new vscode.Range(s.line, s.start, s.line, s.end);
}
