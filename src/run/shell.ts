import { spawn } from 'child_process';

/**
 * Returns `s` written so that the shell of `platform` reads it as a single word.
 *
 * Within the quotes of Windows' shell, `%NAME%` still stands for the variable `NAME`, if it is set.
 */
export function quote(s: string, platform = process.platform): string {
  if (platform === 'win32') {
    return /^[\w.:\\~-]+$/.test(s) ? s : `"${s}"`;
  }
  return /^[\w.:/~-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;
}

/** Runs the shell command `command` in `cwd`, passing what it prints to `print`, and throws if it fails. */
export function runCommand(
  command: string,
  cwd: string,
  print: (text: string) => void
): Promise<void> {
  print(`> ${command}\n`);
  return new Promise((resolve, reject) => {
    const process = spawn(command, { shell: true, cwd });
    for (const stream of [process.stdout, process.stderr]) {
      // Unlike the buffers it is made of, the text never ends inside a character.
      stream.setEncoding('utf8').on('data', print);
    }
    process.on('error', reject);
    process.on('close', (code, signal) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(`'${command}' ended with ${signal ?? `code ${code}`}`)
        );
      }
    });
  });
}
