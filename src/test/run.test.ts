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
import { basename, join } from 'path';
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

suite('Running programs', function () {
  this.timeout(20_000);
  const config = () => vscode.workspace.getConfiguration('hylo');
  let directory: string;
  let compilerPath: string;

  /** The names of the settings changed by the test. */
  const changed: string[] = [];

  /** Changes setting `name` until the end of the test. */
  async function set(name: string, value: unknown) {
    await config().update(name, value, vscode.ConfigurationTarget.Global);
    changed.push(name);
  }

  /** Writes a Hylo file named `name` and returns its location. */
  function write(name: string): vscode.Uri {
    const file = join(directory, name);
    writeFileSync(file, 'public fun main() {}\n');
    return vscode.Uri.file(file);
  }

  setup(async () => {
    // Spaces and characters that shells treat specially must not matter.
    directory = mkdtempSync(join(realpathSync.native(tmpdir()), "hylo r&n's-"));
    compilerPath = writeCompiler(directory);
    await set('compilerPath', compilerPath);
  });

  teardown(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const name of changed.splice(0)) {
      const target = vscode.ConfigurationTarget.Global;
      await config().update(name, undefined, target);
    }
    rmSync(directory, { recursive: true, maxRetries: 5 });
  });

  /** Checks that the program named `name` was compiled to `folder` and ran. */
  function assertRan(name: string, folder = '.hylo_temp') {
    const suffix = process.platform === 'win32' ? '.exe' : '';
    assert.ok(existsSync(join(directory, folder, name + suffix)));
    assert.ok(existsSync(join(directory, folder, 'ran')));
  }

  test('the active file is saved, compiled and run', async () => {
    const editor = await vscode.window.showTextDocument(write('Hello.hylo'));
    await editor.edit((e) => e.insert(new vscode.Position(0, 0), '// a\n'));
    await vscode.commands.executeCommand('hylo.runCurrentFile');
    assertRan('Hello');
    assert.ok(!editor.document.isDirty);
  });

  test('a file picked in a menu runs instead of the active one', async () => {
    await vscode.window.showTextDocument(write('Active.hylo'));
    await vscode.commands.executeCommand(
      'hylo.runCurrentFile',
      write('Picked.hylo')
    );
    assertRan('Picked');
  });

  test('a folder is compiled and run', async () => {
    write('A.hylo');
    await vscode.commands.executeCommand(
      'hylo.compileAndRunFolder',
      vscode.Uri.file(directory)
    );
    assertRan(basename(directory));
  });

  test('a command template is used', async () => {
    await set('compilerPath', 'missing');
    await set('useCommandTemplate', true);
    await set('commandTemplate', `"${compilerPath}" \${ARGS}`);
    await vscode.commands.executeCommand(
      'hylo.runCurrentFile',
      write('Hello.hylo')
    );
    assertRan('Hello');
  });

  test('a relative output directory is one of the program', async () => {
    await set('tempOutputDir', 'build');
    await vscode.commands.executeCommand(
      'hylo.runCurrentFile',
      write('Hello.hylo')
    );
    assertRan('Hello', 'build');
  });

  test('a launch configuration compiles and runs its file', async () => {
    await set('compilerPath', 'missing');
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
      program: write('Hello.hylo').fsPath,
      compilerPath
    });
    await terminated;
    assertRan('Hello');
  });
});
