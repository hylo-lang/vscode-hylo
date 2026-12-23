import {
  DebugSession,
  InitializedEvent,
  OutputEvent,
  TerminatedEvent
} from '@vscode/debugadapter';
import type { DebugProtocol } from '@vscode/debugprotocol';
import * as vscode from 'vscode';
import { compileAndRun, type Program } from './compile-and-run';

/** A debug adapter that only compiles and runs a program, without debugging it. */
class RunSession extends DebugSession {
  constructor(private readonly output: vscode.OutputChannel) {
    super();
  }

  protected override initializeRequest(
    response: DebugProtocol.InitializeResponse
  ) {
    this.sendResponse(response);
    this.sendEvent(new InitializedEvent());
  }

  protected override async launchRequest(
    response: DebugProtocol.LaunchResponse,
    program: DebugProtocol.LaunchRequestArguments & Program
  ) {
    this.sendResponse(response);
    try {
      await compileAndRun(program, this.output);
    } catch (error) {
      this.sendEvent(new OutputEvent(`${error}\n`, 'stderr'));
    }
    this.sendEvent(new TerminatedEvent());
  }
}

/** Registers the adapter of launch configurations of type `hylo`. */
export function registerDebugAdapter(): vscode.Disposable {
  const output = vscode.window.createOutputChannel('Hylo Debug');
  return vscode.Disposable.from(
    output,
    vscode.debug.registerDebugAdapterDescriptorFactory('hylo', {
      createDebugAdapterDescriptor: () =>
        new vscode.DebugAdapterInlineImplementation(new RunSession(output))
    })
  );
}
