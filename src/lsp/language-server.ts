import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  LanguageClient,
  RevealOutputChannelOn,
  TransportKind
} from 'vscode-languageclient/node';
import { executableIn, Installations } from './installation';

/** Hylo's language server: its installation, as the settings ask, and its execution. */
export class LanguageServer implements vscode.Disposable {
  private readonly installations: Installations;

  /** The folder holding the server that development builds of the extension come with. */
  private readonly bundled: string;

  private readonly watcher =
    vscode.workspace.createFileSystemWatcher('**/*.hylo');

  /** The connection to the server, if it was started. */
  private client: LanguageClient | undefined;

  /** The last operation requested. Operations run one after the other. */
  private last: Promise<void> = Promise.resolve();

  /** Creates an instance for the extension of `context`, which logs to `output`. */
  constructor(
    context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel
  ) {
    this.installations = new Installations(
      path.join(context.globalStorageUri.fsPath, 'servers')
    );
    this.bundled = path.join(context.extensionPath, 'dist');
  }

  /** Starts the server, after installing or updating it if the settings ask for it. */
  start(): Promise<void> {
    return this.enqueue(async () => this.run(await this.installed(false)));
  }

  /** Stops the server, if it is running, and starts it again. */
  restart(): Promise<void> {
    return this.enqueue(async () => {
      await this.stop();
      await this.run(await this.installed(false));
    });
  }

  /** Installs the release that the settings ask for, even if they disable updates, and runs it. */
  update(): Promise<void> {
    return this.enqueue(async () => {
      const executable = await this.installed(true);
      await this.stop();
      await this.run(executable);
    });
  }

  /** Returns the result of the server's command `command`, or `undefined` if it is not running. */
  async execute<T>(command: string, argument: unknown): Promise<T | undefined> {
    if (!this.client?.isRunning()) {
      return undefined;
    }
    const parameters = { command, arguments: [argument] };
    return (
      (await this.client.sendRequest<T | null>(
        'workspace/executeCommand',
        parameters
      )) ?? undefined
    );
  }

  /** Stops the server, if it is running. */
  async stop() {
    const client = this.client;
    this.client = undefined;
    if (client?.needsStop()) {
      await client.stop();
    }
  }

  dispose() {
    this.watcher.dispose();
  }

  /** Runs `operation` after those already requested, telling the user if it fails. */
  private enqueue(operation: () => Promise<void>): Promise<void> {
    this.last = this.last.then(operation).catch((error) => {
      this.output.appendLine(String(error));
      vscode.window.showErrorMessage(
        `Hylo's language server is not available. ${error}`
      );
    });
    return this.last;
  }

  /** Runs the server at `executable`. */
  private async run(executable: string) {
    this.output.appendLine(`Starting ${executable}`);
    // A client that failed to start cannot be started again, so each start has its own.
    this.client = new LanguageClient(
      'hylo',
      'Hylo LSP Extension',
      {
        command: executable,
        args: ['--stdio'],
        transport: TransportKind.stdio
      },
      {
        documentSelector: [{ scheme: 'file', language: 'hylo' }],
        synchronize: { configurationSection: 'hylo', fileEvents: this.watcher },
        outputChannel: this.output,
        revealOutputChannelOn: RevealOutputChannelOn.Info
      }
    );
    this.client.registerProposedFeatures();
    await this.client.start();
  }

  /**
   * Returns the path of the server that the settings ask for, installing it if needed. If it cannot
   * be updated, returns the one already installed, unless the update `isExplicit`: asked by the user.
   */
  private async installed(isExplicit: boolean): Promise<string> {
    const config = vscode.workspace.getConfiguration('hylo.languageServer');
    const version = config.get<string>('version')!;
    if (version === 'bundled' || this.isDevelopmentBuild()) {
      const executable = executableIn(this.bundled);
      if (!existsSync(executable)) {
        throw new Error(
          "This build of the extension comes with no server; set 'hylo.languageServer.version' to 'latest'."
        );
      }
      return executable;
    }

    const all = await this.installations.all();
    const isLatest = version === 'latest';
    const current = isLatest ? all[0] : all.find((i) => i.tag === version);
    const mayUpdate =
      isLatest && (isExplicit || config.get<boolean>('autoUpdate')!);
    if (current !== undefined && !mayUpdate) {
      return current.executable;
    }

    try {
      const tag = isLatest ? await this.installations.latest() : version;
      const existing = all.find((i) => i.tag === tag);
      if (existing !== undefined) {
        if (isExplicit) {
          vscode.window.showInformationMessage(
            `Hylo's language server is up to date (${tag}).`
          );
        }
        return existing.executable;
      }
      return await this.install(tag, isExplicit);
    } catch (error) {
      if (current === undefined || isExplicit) {
        throw error;
      }
      this.output.appendLine(
        `Using ${current.tag}, as updating failed: ${error}`
      );
      return current.executable;
    }
  }

  /** Returns `true` iff the extension was built along with the server it comes with. */
  private isDevelopmentBuild(): boolean {
    const manifest = path.join(this.bundled, 'manifest.json');
    return (
      existsSync(manifest) &&
      JSON.parse(readFileSync(manifest, 'utf8')).name === 'dev'
    );
  }

  /** Installs the release tagged `tag`, showing the progress, and returns its executable's path. */
  private async install(tag: string, isExplicit: boolean): Promise<string> {
    this.output.appendLine(`Installing the language server ${tag}`);
    const { executable } = await vscode.window.withProgress(
      {
        location: isExplicit
          ? vscode.ProgressLocation.Notification
          : vscode.ProgressLocation.Window,
        title: `Installing Hylo's language server ${tag}`,
        cancellable: true
      },
      (progress, token) => {
        const abort = new AbortController();
        token.onCancellationRequested(() => abort.abort());
        let shown = 0;
        return this.installations.install(tag, abort.signal, (fraction) => {
          const percent = Math.floor(fraction * 100);
          if (percent > shown) {
            progress.report({
              increment: percent - shown,
              message: `${percent}%`
            });
            shown = percent;
          }
        });
      }
    );
    vscode.window.showInformationMessage(
      `Hylo's language server ${tag} is installed.`
    );
    return executable;
  }
}
