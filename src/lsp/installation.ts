import { existsSync } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { setTimeout } from 'timers/promises';
import { pipeline } from 'stream/promises';
import * as tar from 'tar';

/** A server installed on this machine. */
export interface Installation {
  /** The tag of its release. */
  tag: string;
  /** The path of its executable. */
  executable: string;
}

/** The start of the names of folders whose installation is not complete. */
const partial = '.partial-';

/** Returns the path of the executable of the server in `directory`. */
export function executableIn(directory: string): string {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return path.join(directory, `hylo-language-server${suffix}`);
}

/**
 * The releases of the language server installed in a folder, each in a folder named after its tag.
 *
 * Several windows may share the folder. A release appears in it only once complete, and is never
 * modified afterwards, so that updating affects neither other windows nor, if it fails, this one.
 */
export class Installations {
  /** Creates an instance for the releases of the GitHub repository at `repository` in `directory`. */
  constructor(
    private readonly directory: string,
    private readonly repository = 'https://github.com/hylo-lang/hylo-language-server'
  ) {}

  /** Returns the servers installed, the last one installed first. */
  async all(): Promise<Installation[]> {
    await fs.mkdir(this.directory, { recursive: true });
    const found = [];
    for (const name of await fs.readdir(this.directory)) {
      const executable = executableIn(path.join(this.directory, name));
      if (!name.startsWith(partial) && existsSync(executable)) {
        const { mtimeMs } = await fs.stat(path.join(this.directory, name));
        found.push({ tag: decodeURIComponent(name), executable, mtimeMs });
      }
    }
    return found
      .toSorted((a, b) => b.mtimeMs - a.mtimeMs)
      .map(({ tag, executable }) => ({ tag, executable }));
  }

  /** Returns the tag of the latest release. */
  async latest(): Promise<string> {
    // This address redirects to the release. Unlike GitHub's API, it does not limit the requests of
    // the many machines that may share a network.
    const response = await fetch(`${this.repository}/releases/latest`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(10_000)
    });
    const tag = /\/releases\/tag\/([^/]+)$/.exec(response.url)?.[1];
    if (!response.ok || tag === undefined) {
      throw new Error(
        `The latest release is unknown: GitHub answered ${response.status}.`
      );
    }
    return decodeURIComponent(tag);
  }

  /**
   * Installs the release tagged `tag`, calling `onProgress` with the fraction downloaded, and
   * deletes the others but the last one installed, which another window may be running.
   */
  async install(
    tag: string,
    signal: AbortSignal,
    onProgress: (fraction: number) => void
  ): Promise<Installation> {
    const old = await this.all();
    const system = { darwin: 'macos', win32: 'windows' } as Record<
      string,
      string
    >;
    const target = `${system[process.platform] ?? process.platform}-${process.arch}`;
    const url = `${this.repository}/releases/download/${encodeURIComponent(tag)}/hylo-language-server-${target}.tar.zst`;
    const response = await fetch(url, { signal });
    if (!response.ok || response.body === null) {
      throw new Error(
        `Release '${tag}' of the language server cannot be downloaded for ${target}: GitHub answered ${response.status}.`
      );
    }

    const size = Number(response.headers.get('Content-Length'));
    const temporary = await fs.mkdtemp(path.join(this.directory, partial));
    const destination = path.join(this.directory, encodeURIComponent(tag));
    try {
      await pipeline(
        response.body,
        async function* (chunks: AsyncIterable<Uint8Array>) {
          let done = 0;
          for await (const c of chunks) {
            done += c.length;
            onProgress(done / size);
            yield c;
          }
        },
        tar.x({ zstd: true, cwd: temporary, strip: 1 }),
        { signal }
      );
      if (!existsSync(executableIn(temporary))) {
        throw new Error(`Release '${tag}' does not contain a language server.`);
      }
      await move(temporary, destination);
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }

    for (const { executable } of old.slice(1)) {
      await this.remove(path.dirname(executable));
    }
    await this.removeAbandoned();
    return { tag, executable: executableIn(destination) };
  }

  /** Deletes what installations interrupted by the end of their process left. */
  private async removeAbandoned() {
    const aDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    for (const name of await fs.readdir(this.directory)) {
      if (name.startsWith(partial)) {
        const folder = path.join(this.directory, name);
        // Another window may be using a recent one, and delete it meanwhile.
        const modified = await fs.stat(folder).then(
          (s) => s.mtimeMs,
          () => Infinity
        );
        if (modified < aDayAgo) {
          await fs.rm(folder, { recursive: true, force: true });
        }
      }
    }
  }

  /** Deletes the installation in `directory`, unless it is in use on Windows. */
  private async remove(directory: string) {
    const temporary = await fs.mkdtemp(path.join(this.directory, partial));
    try {
      // Windows refuses to move the folder of a running program, which leaves it intact.
      await fs.rename(directory, path.join(temporary, 'old'));
    } catch {
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
}

/** Moves the server in folder `source` to `destination`, unless another window has put one there. */
async function move(source: string, destination: string) {
  for (let attempt = 1; !existsSync(executableIn(destination)); attempt++) {
    try {
      // Without its executable, which antivirus software may have deleted, a server is of no use.
      await fs.rm(destination, { recursive: true, force: true });
      return await fs.rename(source, destination);
    } catch (error) {
      // On Windows, antivirus software may hold new files open for a moment.
      if (attempt === 20) {
        throw error;
      }
      await setTimeout(100);
    }
  }
}
