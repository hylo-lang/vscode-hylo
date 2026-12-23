import * as vscode from 'vscode';
import {
  IRModule,
  Slice,
  type Dialect,
  type IRValue
} from '@hylo-lang/ir-core';
import {
  SliceDecorations,
  range,
  type PickedSlice,
  type Shown
} from './slice-decorations';
import { DefUseGraphPanel } from './def-use-graph-panel';

/** The dialect of each IR language, by language identifier. */
const dialects = new Map<string, Dialect>([
  ['hylo-ir-expected', 'hylo'],
  ['hylo-ir-observed', 'hylo'],
  ['llvm-ir-expected', 'llvm'],
  ['llvm-ir-observed', 'llvm']
]);

/** The context key that is `true` iff the active editor shows a slice or its lane column. */
const sliceShownKey = 'hylo.ir.defUseChainShown';

/**
 * The def-use inspection of IR editors: the slice of a value picked by double-clicking it, which
 * stays while the cursor moves until Escape clears it, and the providers of navigation and renaming of IR values.
 *
 * The text only moves aside for the lanes when a slice is picked, and only moves back on Escape.
 */
export class DefUseController implements vscode.Disposable {
  /** The parsed documents, by URI, with the version parsed. */
  private readonly modules = new Map<
    string,
    { version: number; module: IRModule }
  >();

  /** What is shown in each document showing something, by URI. */
  private readonly shown = new Map<string, NonNullable<Shown>>();

  /** The decorations showing slices. */
  private readonly decorations = new SliceDecorations();

  /** The graph panel, if open. */
  private graph: DefUseGraphPanel | undefined;

  /** The resources to dispose with this instance. */
  private readonly subscriptions: vscode.Disposable[];

  /** Creates an instance for the extension in `extensionDirectory`, which starts observing editors. */
  constructor(private readonly extensionDirectory: vscode.Uri) {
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
        // The event is also sent when only the dirty state changes, as on save.
        if (e.contentChanges.length === 0) {
          return;
        }
        const shown = this.shown.get(e.document.uri.toString());
        if (typeof shown === 'object') {
          this.show(e.document, 'blank');
        } else if (
          shown === 'blank' &&
          e.contentChanges.some(
            (c) => c.text.includes('\n') || !c.range.isSingleLine
          )
        ) {
          // New lines need the lane column too.
          this.redraw(e.document);
        }
      }),
      // Changing the language of a document closes and reopens it, in the same editors.
      vscode.workspace.onDidOpenTextDocument((doc) => this.redraw(doc)),
      vscode.workspace.onDidCloseTextDocument((doc) => {
        this.show(doc, undefined);
        this.modules.delete(doc.uri.toString());
        for (const e of vscode.window.visibleTextEditors) {
          if (e.document === doc) {
            this.decorations.clear(e);
          }
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('editor')) {
          this.redraw();
        }
      }),
      vscode.commands.registerCommand('hylo.ir.showDefUseGraph', () =>
        this.showGraph()
      ),
      vscode.commands.registerTextEditorCommand(
        'hylo.ir.showDefUseChain',
        (e) => {
          const p = e.selection.active;
          const o = this.module(e.document)?.occurrence(p.line, p.character);
          if (o !== undefined) {
            this.show(e.document, { slice: new Slice(o.value), selection: o });
          }
        }
      ),
      vscode.commands.registerTextEditorCommand(
        'hylo.ir.clearDefUseChain',
        (e) => {
          this.show(e.document, undefined);
          // Escape also cancels the selection, which the binding of this command shadows.
          e.selection = new vscode.Selection(
            e.selection.active,
            e.selection.active
          );
        }
      ),
      vscode.languages.registerDefinitionProvider(selector, {
        provideDefinition: (doc, pos) => {
          const def = this.valueAt(doc, pos)?.definition;
          return def ? new vscode.Location(doc.uri, range(def)) : undefined;
        }
      }),
      vscode.languages.registerReferenceProvider(selector, {
        provideReferences: (doc, pos, context) => {
          const v = this.valueAt(doc, pos);
          const all = context.includeDeclaration ? v?.occurrences : v?.uses;
          return all?.map((o) => new vscode.Location(doc.uri, range(o)));
        }
      }),
      vscode.languages.registerDocumentHighlightProvider(selector, {
        provideDocumentHighlights: (doc, pos) => {
          const v = this.valueAt(doc, pos);
          const { Read, Write } = vscode.DocumentHighlightKind;
          return v?.occurrences.map(
            (o) =>
              new vscode.DocumentHighlight(
                range(o),
                v.uses.includes(o) ? Read : Write
              )
          );
        }
      }),
      vscode.languages.registerRenameProvider(selector, {
        prepareRename: (doc, pos) => {
          const o = this.module(doc)?.occurrence(pos.line, pos.character);
          if (o === undefined) {
            throw new Error('There is no IR value to rename here.');
          }
          return range(o);
        },
        provideRenameEdits: (doc, pos, name) => {
          const module = this.module(doc);
          const v = this.valueAt(doc, pos);
          if (module === undefined || v === undefined) {
            return undefined;
          }
          const edits = module.rename(v, name);
          if (edits === undefined) {
            throw new Error(`'${v.name}' cannot be renamed to '${name}'.`);
          }
          const result = new vscode.WorkspaceEdit();
          for (const e of edits) {
            result.replace(doc.uri, range(e), e.text);
          }
          return result;
        }
      }),
      vscode.languages.registerHoverProvider(selector, {
        provideHover: (doc, pos) => {
          const module = this.module(doc);
          const v = this.valueAt(doc, pos);
          if (module === undefined || v === undefined) {
            return undefined;
          }
          const md = new vscode.MarkdownString().appendCodeblock(
            module.definitionText(v),
            doc.languageId
          );
          return new vscode.Hover(
            md.appendMarkdown(
              `${v.uses.length} use${v.uses.length === 1 ? '' : 's'}`
            )
          );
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
  private valueAt(
    doc: vscode.TextDocument,
    pos: vscode.Position
  ): IRValue | undefined {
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
    const o = this.module(editor.document)?.occurrence(
      s.start.line,
      s.start.character
    );
    if (o !== undefined && s.end.line === o.line && s.end.character <= o.end) {
      this.show(editor.document, { slice: new Slice(o.value), selection: o });
    }
  }

  /** Returns the slice shown in the document at `uri`, if any. */
  slice(uri: vscode.Uri): PickedSlice | undefined {
    const shown = this.shown.get(uri.toString());
    return shown === 'blank' ? undefined : shown;
  }

  /** Shows `shown` in the editors of `doc`, and its slice, if any, in the graph panel. */
  private show(doc: vscode.TextDocument, shown: Shown) {
    const key = doc.uri.toString();
    if (shown === undefined) {
      this.shown.delete(key);
    } else {
      this.shown.set(key, shown);
    }
    if (typeof shown === 'object') {
      this.draw(doc, shown);
    } else {
      this.graph?.clear(doc);
    }
    this.redraw(doc);
    this.updateContext();
  }

  /** Draws `picked`, a slice of `doc`, in the graph panel, if it is open. */
  private draw(doc: vscode.TextDocument, picked: PickedSlice) {
    const module = this.module(doc);
    if (module !== undefined) {
      this.graph?.show(doc, module, picked.slice);
    }
  }

  /** Sets the context key telling whether the active editor shows a slice or its lane column. */
  private updateContext() {
    const doc = vscode.window.activeTextEditor?.document;
    const shown = doc !== undefined && this.shown.has(doc.uri.toString());
    vscode.commands.executeCommand('setContext', sliceShownKey, shown);
  }

  /** Redraws the visible IR editors, only those of `doc` if given. */
  private redraw(doc?: vscode.TextDocument) {
    for (const e of vscode.window.visibleTextEditors) {
      if (
        dialects.has(e.document.languageId) &&
        (doc === undefined || e.document === doc)
      ) {
        this.decorations.show(e, this.shown.get(e.document.uri.toString()));
      }
    }
  }

  /** Opens the graph panel beside the active editor, or brings it to the front. */
  private showGraph() {
    if (this.graph === undefined) {
      this.graph = new DefUseGraphPanel(this.extensionDirectory, () => {
        this.graph = undefined;
      });
    } else {
      this.graph.reveal();
    }
    const doc = vscode.window.activeTextEditor?.document;
    const picked = doc ? this.slice(doc.uri) : undefined;
    if (doc !== undefined && picked !== undefined) {
      this.draw(doc, picked);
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
