import * as vscode from 'vscode';
import {
  ImplicitContextViewProvider,
  viewType
} from './implicit-context-view-provider';
import { DefUseController } from './ir/def-use-controller';
import { LanguageServer } from './lsp/language-server';
import { registerRunCommands } from './run/commands';
import { registerDebugAdapter } from './run/debug-adapter';

let languageServer: LanguageServer | undefined;

/** Starts the extension, and returns what tests inspect. */
export function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel('Hylo');
  const irInspection = new DefUseController(context.extensionUri);
  const server = new LanguageServer(context, output);
  const implicitContext = new ImplicitContextViewProvider(
    context.extensionUri,
    (location) => server.execute<string[]>('givens', location)
  );
  languageServer = server;

  context.subscriptions.push(
    output,
    irInspection,
    server,
    implicitContext,
    vscode.window.registerWebviewViewProvider(viewType, implicitContext),
    registerRunCommands(output),
    registerDebugAdapter(),
    vscode.commands.registerCommand('hylo.restartLanguageServer', () =>
      server.restart()
    ),
    vscode.commands.registerCommand('hylo.updateLanguageServer', () =>
      server.update()
    )
  );

  // Not awaited, as the rest of the extension needs no server.
  void server.start();
  return { irInspection, server };
}

export async function deactivate() {
  await languageServer?.stop();
}
