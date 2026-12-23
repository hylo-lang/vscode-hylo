import { mkdirSync, readdirSync } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { quote, runCommand } from './shell';

/** What to compile and run, and how; the settings of the same names provide what is left out. */
export interface Program {
  /** The path of a Hylo file or, if `isFolder`, of a folder containing some at any depth. */
  program: string;
  isFolder?: boolean;
  /** The directory in which to run commands. */
  cwd?: string;
  compilerPath?: string;
  useCommandTemplate?: boolean;
  commandTemplate?: string;
  tempOutputDir?: string;
}

/** Compiles `p` and runs the result, showing what both print in `output`. */
export async function compileAndRun(p: Program, output: vscode.OutputChannel) {
  output.clear();
  output.show(true);

  const config = vscode.workspace.getConfiguration('hylo');
  const program = path.resolve(p.program);
  const sources = p.isFolder ? hyloFiles(program) : [program];
  if (sources.length === 0) {
    throw new Error(`There are no Hylo files in '${program}'.`);
  }

  const root =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
    path.dirname(sources[0]!);
  const outputDirectory = path.resolve(
    root,
    (p.tempOutputDir ?? config.get<string>('tempOutputDir')!).replaceAll(
      '${workspaceFolder}',
      () => root
    )
  );
  mkdirSync(outputDirectory, { recursive: true });
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const executable = path.join(
    outputDirectory,
    path.basename(program, '.hylo') + suffix
  );

  const args = ['-o', executable, ...sources].map((a) => quote(a)).join(' ');
  const compile =
    (p.useCommandTemplate ?? config.get<boolean>('useCommandTemplate'))
      ? (p.commandTemplate ?? config.get<string>('commandTemplate')!).replace(
          '${ARGS}',
          () => args
        )
      : `${quote(p.compilerPath ?? config.get<string>('compilerPath')!)} ${args}`;

  const cwd = p.cwd ?? root;
  const print = (text: string) => output.append(text);
  await runCommand(compile, cwd, print);
  await runCommand(quote(executable), cwd, print);
}

/** Returns the paths of the Hylo files in `directory`, at any depth. */
function hyloFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory() && e.name.endsWith('.hylo'))
    .map((e) => path.join(e.parentPath, e.name))
    .toSorted();
}
