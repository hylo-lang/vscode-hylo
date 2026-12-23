import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'fs';
import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import * as tar from 'tar';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { executableIn, Installations } from './installation';

/** What the server does with the archives it is asked for. */
let mode: 'whole' | 'truncated' | 'stuck' | 'missing' = 'whole';
let server: Server;
let archive: Buffer;
let directory: string;
let installations: Installations;

beforeAll(async () => {
  const source = mkdtempSync(join(tmpdir(), 'hylo-archive-'));
  writeFileSync(executableIn(source), 'x'.repeat(100_000));
  mkdirSync(join(source, 'resources/nested'), { recursive: true });
  writeFileSync(join(source, 'resources/nested/a.hylo'), 'a');
  const file = join(mkdtempSync(join(tmpdir(), 'hylo-archive-')), 'a.tar.zst');
  await tar.c({ zstd: true, file, cwd: source }, ['.']);
  archive = readFileSync(file);

  server = createServer((request, response) => {
    if (request.url === '/releases/latest') {
      response.writeHead(302, { Location: '/releases/tag/v2' }).end();
    } else if (request.url === '/releases/tag/v2') {
      response.end();
    } else if (mode === 'missing') {
      response.writeHead(404).end();
    } else {
      response.writeHead(200, { 'Content-Length': archive.length });
      if (mode === 'whole') {
        response.end(archive);
      } else {
        response.write(archive.subarray(0, archive.length / 2), () => {
          if (mode === 'truncated') {
            response.destroy();
          }
        });
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

beforeEach(() => {
  mode = 'whole';
  directory = join(mkdtempSync(join(tmpdir(), 'hylo-install-')), 'servers');
  const { port } = server.address() as AddressInfo;
  installations = new Installations(directory, `http://localhost:${port}`);
});

const install = (tag: string, signal = new AbortController().signal) =>
  installations.install(tag, signal, () => {});
const tags = async () => (await installations.all()).map((i) => i.tag);

test('the latest release is found', async () => {
  expect(await installations.latest()).toBe('v2');
});

test('a release is installed whole', async () => {
  const progress: number[] = [];
  const { signal } = new AbortController();
  const i = await installations.install('v1', signal, (p) => progress.push(p));
  expect(await installations.all()).toEqual([i]);
  expect(readFileSync(i.executable).length).toBe(100_000);
  expect(
    readFileSync(join(directory, 'v1/resources/nested/a.hylo'), 'utf8')
  ).toBe('a');
  expect(progress.at(-1)).toBe(1);
});

test.each(['truncated', 'missing'] as const)(
  'a %s download changes nothing',
  async (m) => {
    await install('v1');
    mode = m;
    await expect(install('v2')).rejects.toThrow();
    expect(readdirSync(directory)).toEqual(['v1']);
  }
);

test('a cancelled download changes nothing', async () => {
  await install('v1');
  mode = 'stuck';
  await expect(install('v2', AbortSignal.timeout(200))).rejects.toThrow();
  expect(readdirSync(directory)).toEqual(['v1']);
});

test('the last two installations are kept, the last one first', async () => {
  for (const tag of ['v3', 'v1', 'release/2']) {
    await install(tag);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect(await tags()).toEqual(['release/2', 'v1']);
});

test('several windows may install the same release at once', async () => {
  await Promise.all([install('v1'), install('v1'), install('v1')]);
  expect(readdirSync(directory)).toEqual(['v1']);
});

test('an installation without its executable is replaced', async () => {
  const { executable } = await install('v1');
  rmSync(executable);
  expect(await installations.all()).toEqual([]);
  await install('v1');
  expect(await tags()).toEqual(['v1']);
});

test('what an interrupted installation left is deleted after a day', async () => {
  for (const name of ['.partial-old', '.partial-new']) {
    mkdirSync(join(directory, name), { recursive: true });
  }
  const old = Date.now() / 1000 - 25 * 60 * 60;
  utimesSync(join(directory, '.partial-old'), old, old);
  await install('v1');
  expect(readdirSync(directory).toSorted()).toEqual(['.partial-new', 'v1']);
});
