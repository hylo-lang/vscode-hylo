import * as vscode from 'vscode';
import { compileAndRun, type Program } from './compile-and-run';

/** Registers the commands running programs, which show what they print in `output`. */
export function registerRunCommands(
  output: vscode.OutputChannel
): vscode.Disposable {
  const run = async (program: Program) => {
    try {
      await compileAndRun(program, output);
    } catch (error) {
      output.appendLine(String(error));
      vscode.window.showErrorMessage(`Failed to run the program. ${error}`);
    }
  };

  // Menus pass the file or folder they were opened on; the command palette passes nothing.
  return vscode.Disposable.from(
    vscode.commands.registerCommand(
      'hylo.runCurrentFile',
      async (uri?: vscode.Uri) => {
        const program = await savedFile(uri);
        if (program !== undefined) {
          await run({ program });
        }
      }
    ),
    vscode.commands.registerCommand(
      'hylo.compileAndRunFolder',
      async (uri?: vscode.Uri) => {
        const folder = uri ?? (await pickFolder());
        if (folder !== undefined) {
          await run({ program: folder.fsPath, isFolder: true });
        }
      }
    ),
    vscode.commands.registerCommand(
      'hylo.startDebugging',
      async (uri?: vscode.Uri) => {
        const program = await savedFile(uri);
        if (program !== undefined) {
          await vscode.debug.startDebugging(undefined, {
            type: 'hylo',
            request: 'launch',
            name: 'Debug Hylo File',
            program
          });
        }
      }
    )
  );
}

/**
 * Returns the path of the Hylo file at `uri`, or in the active editor if undefined, after saving it.
 * Returns `undefined`, after telling the user why unless they cancelled, if there is none.
 */
async function savedFile(uri?: vscode.Uri): Promise<string | undefined> {
  const document = uri
    ? await vscode.workspace.openTextDocument(uri)
    : vscode.window.activeTextEditor?.document;
  if (document?.languageId !== 'hylo') {
    vscode.window.showErrorMessage('Open a Hylo file to run it.');
    return undefined;
  }
  const saved = document.isDirty
    ? await vscode.workspace.save(document.uri)
    : document.uri;
  return saved?.fsPath;
}

/** Returns the folder that the user picks, if any. */
async function pickFolder(): Promise<vscode.Uri | undefined> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFolders: true,
    canSelectFiles: false,
    openLabel: 'Select Folder with Hylo Files'
  });
  return picked?.[0];
}
