import * as assert from 'assert';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import type { DefUseController } from '../ir/def-use-controller';

const hylo = `fun f(let %p0: S) {
%b0:
  %r0 = access [let] %p0
  %r1 = end %r0
}
`;

const llvm = `define void @f(i1 %0) {
  br i1 %0, label %2, label %2

2:
  ret void
}
`;

suite('IR inspection', () => {
  let directory: string;
  let controller: DefUseController;

  suiteSetup(async () => {
    directory = mkdtempSync(join(tmpdir(), 'hylo-ir-'));
    const extension = vscode.extensions.getExtension('hylo-lang.hylo')!;
    controller = (await extension.activate()).irInspection;
  });

  suiteTeardown(() => rmSync(directory, { recursive: true }));

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /** Opens a new file named `name` containing `text`. */
  async function open(name: string, text: string): Promise<vscode.TextEditor> {
    const path = join(directory, name);
    writeFileSync(path, text);
    const document = await vscode.workspace.openTextDocument(path);
    return vscode.window.showTextDocument(document);
  }

  /** Shows the slice of the value at column `column` of line `line`. */
  async function pick(editor: vscode.TextEditor, line: number, column: number) {
    editor.selection = new vscode.Selection(line, column, line, column);
    await vscode.commands.executeCommand('hylo.ir.showDefUseChain');
  }

  /** Returns the lines and columns at which `locations` start. */
  const starts = (locations: { range: vscode.Range }[]) =>
    locations.map((l) => [l.range.start.line, l.range.start.character]);

  test('definitions, references and highlights are found', async () => {
    const { document } = await open('navigation.raw-ir.expected', hylo);
    const p = new vscode.Position(3, 13);
    const ask = (command: string) =>
      vscode.commands.executeCommand<vscode.Location[]>(
        command,
        document.uri,
        p
      );
    assert.deepStrictEqual(
      starts(await ask('vscode.executeDefinitionProvider')),
      [[2, 2]]
    );
    assert.deepStrictEqual(
      starts(await ask('vscode.executeReferenceProvider')),
      [
        [2, 2],
        [3, 12]
      ]
    );
    assert.deepStrictEqual(
      starts(await ask('vscode.executeDocumentHighlights')),
      [
        [2, 2],
        [3, 12]
      ]
    );
  });

  test('renaming a block edits its label and its uses', async () => {
    const { document } = await open('rename.llvm-ir.expected', llvm);
    const rename = (name: string) =>
      vscode.commands.executeCommand<vscode.WorkspaceEdit>(
        'vscode.executeDocumentRenameProvider',
        document.uri,
        new vscode.Position(3, 0),
        name
      );
    assert.ok(await vscode.workspace.applyEdit(await rename('exit')));
    const expected = llvm.replace(/%2/g, '%exit').replace('\n2:', '\nexit:');
    assert.strictEqual(document.getText(), expected);
    await assert.rejects(async () => rename('0'), /cannot be renamed/);
  });

  test('a slice survives saving but not editing', async () => {
    const editor = await open('save.raw-ir.expected', hylo);
    const { document } = editor;
    await editor.edit((e) => e.insert(new vscode.Position(5, 0), '\n'));
    await pick(editor, 2, 3);
    assert.strictEqual(
      controller.slice(document.uri)?.slice.criterion.name,
      '%r0'
    );
    assert.ok(document.isDirty);
    // Saving sends a change without edits, which used to clear the slice.
    const saved = new Promise<vscode.TextDocumentChangeEvent>((resolve) => {
      const s = vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === document && !document.isDirty) {
          s.dispose();
          resolve(e);
        }
      });
    });
    assert.ok(await document.save());
    assert.strictEqual((await saved).contentChanges.length, 0);
    assert.strictEqual(
      controller.slice(document.uri)?.slice.criterion.name,
      '%r0'
    );
    await editor.edit((e) => e.insert(new vscode.Position(5, 0), '\n'));
    assert.strictEqual(controller.slice(document.uri), undefined);
  });

  test('a slice does not outlive the language of its document', async () => {
    const { document } = await open('language.raw-ir.expected', hylo);
    await pick(vscode.window.activeTextEditor!, 2, 3);
    await vscode.languages.setTextDocumentLanguage(document, 'plaintext');
    assert.strictEqual(controller.slice(document.uri), undefined);
  });

  test('a slice is cleared from an editor', async () => {
    const editor = await open('clear.raw-ir.expected', hylo);
    await pick(editor, 2, 3);
    await vscode.commands.executeCommand('hylo.ir.clearDefUseChain');
    assert.strictEqual(controller.slice(editor.document.uri), undefined);
  });
});
