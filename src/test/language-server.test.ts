import * as assert from 'assert';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import type { LanguageServer } from '../lsp/language-server';

suite('Language server', function () {
  // The server is downloaded.
  this.timeout(120_000);
  let server: LanguageServer;

  /** Sets the version of the server to use. */
  const setVersion = (version: string | undefined) =>
    vscode.workspace
      .getConfiguration('hylo.languageServer')
      .update('version', version, vscode.ConfigurationTarget.Global);

  /** Returns the number of symbols that the server finds in a Hylo file. */
  async function symbols(): Promise<number> {
    const file = join(mkdtempSync(join(tmpdir(), 'hylo-lsp-')), 'a.hylo');
    writeFileSync(file, 'fun f() {}\nfun g() {}\n');
    const document = await vscode.workspace.openTextDocument(file);
    const found = await vscode.commands.executeCommand<unknown[] | undefined>(
      'vscode.executeDocumentSymbolProvider',
      document.uri
    );
    return found?.length ?? 0;
  }

  suiteSetup(async () => {
    const extension = vscode.extensions.getExtension('hylo-lang.hylo')!;
    server = (await extension.activate()).server;
    // Wait for the server to be started.
    await server.restart();
  });

  suiteTeardown(() => setVersion(undefined));

  test('the server is installed and answers', async () => {
    assert.strictEqual(await symbols(), 2);
  });

  test('a server that cannot be installed can be replaced', async () => {
    await setVersion('v0.0.0');
    await server.restart();
    assert.strictEqual(await symbols(), 0);
    await setVersion(undefined);
    await vscode.commands.executeCommand('hylo.updateLanguageServer');
    assert.strictEqual(await symbols(), 2);
  });
});
