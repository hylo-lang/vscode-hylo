import * as assert from 'assert';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';

/** A program creating the file `ran` next to itself. */
const program = `class P {
  static void Main() {
    System.IO.File.WriteAllText(System.AppDomain.CurrentDomain.BaseDirectory + "ran", "");
  }
}
`;

/**
 * Writes to `directory` a stand-in for the compiler, which writes such a program exactly where `-o`
 * says, and returns its path.
 */
function writeCompiler(directory: string): string {
  if (process.platform === 'win32') {
    const csc = '%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
    writeFileSync(join(directory, 'p.cs'), program);
    const compiler = join(directory, 'compiler.cmd');
    writeFileSync(
      compiler,
      `@${csc} /nologo /out:"%~dp0p.exe" "%~dp0p.cs" && copy /y "%~dp0p.exe" "%~2"\r\n`
    );
    return compiler;
  }
  const compiler = join(directory, 'compiler');
  writeFileSync(
    compiler,
    `#!/bin/sh\nprintf '#!/bin/sh\\ntouch "$(dirname "$0")/ran"\\n' > "$2"\nchmod +x "$2"\n`
  );
  chmodSync(compiler, 0o755);
  return compiler;
}

suite('Running programs', () => {
  let directory: string;
  let compilerPath: string;
  let source: string;

  suiteSetup(async function () {
    // Activating the extension downloads the language server of Hylo.
    this.timeout(90_000);
    await vscode.extensions.getExtension('hylo-lang.hylo')!.activate();
  });

  setup(() => {
    directory = mkdtempSync(join(realpathSync.native(tmpdir()), 'hylo-run-'));
    compilerPath = writeCompiler(directory);
    source = join(directory, 'Hello.hylo');
    writeFileSync(source, 'public fun main() {}\n');
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmSync(directory, { recursive: true });
  });

  /** Checks that the program compiled from `source` ran. */
  function assertRan() {
    assert.ok(existsSync(join(directory, '.hylo_temp', 'ran')));
  }

  test('the current file is compiled and run', async function () {
    this.timeout(20_000);
    const config = vscode.workspace.getConfiguration('hylo');
    const target = vscode.ConfigurationTarget.Global;
    await config.update('compilerPath', compilerPath, target);
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(source));
      await vscode.commands.executeCommand('hylo.runCurrentFile');
    } finally {
      await config.update('compilerPath', undefined, target);
    }
    assertRan();
  });

  test('a launch configuration compiles and runs its file', async function () {
    this.timeout(20_000);
    const terminated = new Promise<void>((resolve) => {
      const listener = vscode.debug.onDidTerminateDebugSession(() => {
        listener.dispose();
        resolve();
      });
    });
    await vscode.debug.startDebugging(undefined, {
      type: 'hylo',
      request: 'launch',
      name: 'Run',
      program: source,
      compilerPath
    });
    await terminated;
    assertRan();
  });
});
