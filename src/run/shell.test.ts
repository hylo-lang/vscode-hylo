import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, test } from 'vitest';
import { quote, runCommand } from './shell';

const directory = mkdtempSync(join(tmpdir(), 'hylo shell-'));

/** Runs `script` with Node, passing it `args`, and returns what it printed. */
async function run(script: string, ...args: string[]): Promise<string> {
  const file = join(directory, 'script.js');
  writeFileSync(file, script);
  let output = '';
  const command = ['node', quote(file), ...args.map((a) => quote(a))].join(' ');
  await runCommand(command, directory, (s) => (output += s));
  return output.slice(output.indexOf('\n') + 1);
}

describe('Shell', () => {
  test('quoted words are passed unchanged', async () => {
    const words = [
      'plain',
      'two  words',
      'a;echo b',
      'a&echo b',
      'a|b',
      '$(echo a)',
      '`echo a`',
      "it's",
      '(a)',
      '^a',
      'é𝄞',
      '*'
    ];
    const echo = 'console.log(JSON.stringify(process.argv.slice(2)))';
    expect(JSON.parse(await run(echo, ...words))).toEqual(words);
  });

  test('plain paths are not quoted', () => {
    expect(quote('~/bin/hc', 'linux')).toBe('~/bin/hc');
    expect(quote('C:\\bin\\hc.exe', 'win32')).toBe('C:\\bin\\hc.exe');
    expect(quote('C:/bin/hc.exe', 'win32')).toBe('"C:/bin/hc.exe"');
  });

  test('output is unchanged, however it is split', async () => {
    const script = `
      const parts = ['a', '\\n', '  ', Buffer.from([0xc3]), Buffer.from([0xa9]), '\\n\\n'];
      const next = () => {
        if (parts.length > 0) process.stdout.write(parts.shift(), () => setTimeout(next, 30));
      };
      next();`;
    expect(await run(script)).toBe('a\n  é\n\n');
  });

  test('failures are reported', async () => {
    await expect(run('process.exit(3)')).rejects.toThrow('ended with code 3');
  });
});
