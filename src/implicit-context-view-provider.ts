import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import type { ImplicitContextChanged } from './webview/implicit-context-view';

/** The identifier of the view in the extension's manifest. */
export const viewType = 'hylo.implicit-context';

/** Shows the givens visible from the cursor of the active Hylo editor. */
export class ImplicitContextViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private view?: vscode.WebviewView;

  private readonly subscriptions: vscode.Disposable[];

  /**
   * Creates an instance for the extension in `extensionDirectory`, which asks `givens` for those
   * visible from a location in LSP's format.
   */
  constructor(
    private readonly extensionDirectory: vscode.Uri,
    private readonly givens: (
      location: unknown
    ) => Promise<string[] | undefined>
  ) {
    this.subscriptions = [
      vscode.window.onDidChangeTextEditorSelection((e) =>
        this.update(e.textEditor)
      ),
      vscode.window.onDidChangeActiveTextEditor((editor) =>
        this.update(editor)
      ),
      vscode.workspace.onDidChangeTextDocument((e) => {
        const editor = vscode.window.activeTextEditor;
        if (editor?.document === e.document) {
          void this.update(editor);
        }
      })
    ];
  }

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionDirectory]
    };
    const script = view.webview.asWebviewUri(
      vscode.Uri.joinPath(this.extensionDirectory, 'out/webview.js')
    );
    view.webview.html = html(script, randomUUID());
  }

  /** Shows the givens visible from the cursor of `editor`, if it is a Hylo editor. */
  private async update(editor: vscode.TextEditor | undefined) {
    if (this.view === undefined || editor?.document.languageId !== 'hylo') {
      return;
    }
    const { line, character } = editor.selection.active;
    const position = { line, character };
    const message: ImplicitContextChanged = { givens: [] };
    try {
      const location = {
        uri: editor.document.uri.toString(),
        range: { start: position, end: position }
      };
      message.givens = (await this.givens(location)) ?? [];
    } catch {
      // The server reports an error where there is nothing to show, such as in an invalid program.
    }
    await this.view.webview.postMessage(message);
  }

  dispose() {
    for (const s of this.subscriptions) {
      s.dispose();
    }
  }
}

/** Returns the HTML of the view, whose script is at `script` and carries `nonce`. */
function html(script: vscode.Uri, nonce: string): string {
  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
</head>
<body>
<div id="view-root"></div>
<script nonce="${nonce}" src="${script}" type="module"></script>
</body>
</html>`;
}
