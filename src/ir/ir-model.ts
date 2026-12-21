// A def-use model of Hylo IR and LLVM IR text, as printed by `hc --emit ir`, `raw-ir` or `llvm`.
//
// This module does not depend on `vscode`, so it can be exercised from plain Node.

/** The syntax of an IR's function-local names. */
export interface Dialect {
  /** Matches the first line of a function definition, which opens its body; declarations do not match. */
  functionHeader: RegExp;
  /** Matches a block label at the start of a line, capturing the label's name as it is used. */
  label: RegExp;
  /** Returns the name by which the label matched by `match` is used. */
  labelName: (match: RegExpExecArray) => string;
  /** Matches the local names of a line; global. */
  name: RegExp;
  /** Matches a comment, up to the end of the line. */
  comment: RegExp;
  /** Matches a module-level declaration whose first capture is a name that does not denote a value. */
  nonValue: RegExp | undefined;
}

/** Hylo IR: `fun` functions, `%b0:` labels, names like `%r0`, `%p0`, `%b0`. */
export const hyloIR: Dialect = {
  functionHeader: /^fun .*\{\s*$/,
  label: /^(%\w+):\s*$/,
  labelName: (m) => m[1] ?? '',
  name: /%[A-Za-z_]\w*/g,
  comment: /\/\/.*$/,
  nonValue: undefined
};

/** LLVM IR: `define` functions, `entry:` or `4:` labels, names like `%0`, `%x.y`, `%"a b"`. */
export const llvmIR: Dialect = {
  functionHeader: /^define .*\{\s*$/,
  label: /^([-\w$.]+|"[^"]*"):/,
  labelName: (m) => `%${m[1] ?? ''}`,
  name: /%(?:[-A-Za-z$._][-\w$.]*|\d+|"[^"]*")/g,
  comment: /;.*$/,
  nonValue: /^(%(?:[-A-Za-z$._][-\w$.]*|\d+|"[^"]*"))\s*=\s*type\b/
};

/** What a name denotes. */
export type ValueKind = 'register' | 'parameter' | 'block';

/** A span of one line of text. */
export interface TextSpan {
  /** The zero-based line. */
  line: number;
  /** The zero-based column of the first character. */
  start: number;
  /** The zero-based column past the last character. */
  end: number;
}

/** An appearance of a value's name: its definition or one of its uses. */
export interface Occurrence {
  /** Where the name is written. */
  span: TextSpan;
  /** The value named. */
  value: IRValue;
  /** The instruction containing the occurrence, if any. */
  instruction: IRInstruction | undefined;
}

/** A register, parameter or block of a function. */
export interface IRValue {
  /** The name, including its leading `%`. */
  name: string;
  /** What the name denotes. */
  kind: ValueKind;
  /** The header of the function declaring the value, without the trailing `{`. */
  functionSignature: string;
  /** The definition, if the text contains one. */
  definition: Occurrence | undefined;
  /** The uses, in text order. */
  uses: Occurrence[];
}

/** Returns the text defining `v`: its instruction, its label, or its function's header. */
export function definitionText(v: IRValue): string {
  switch (v.kind) {
    case 'register':
      return v.definition?.instruction?.text ?? v.name;
    case 'block':
      return `${v.name}:`;
    case 'parameter':
      return v.functionSignature;
  }
}

/** An instruction of a function body. */
export interface IRInstruction {
  /** The text of the line without leading whitespace. */
  text: string;
  /** The register this instruction defines, if any. */
  result: IRValue | undefined;
  /** The uses of the instruction's operands, in text order. */
  operands: Occurrence[];
}

/** The def-use structure of an IR text. */
export class IRModule {
  /** The occurrences of each line, in column order, indexed by line. */
  private readonly occurrencesByLine: Occurrence[][] = [];

  /** The names that do not denote values, such as LLVM's named types. */
  private readonly nonValues = new Set<string>();

  /** Parses `text`, written in `dialect`; performance: O(n) where n is the length of `text`. */
  constructor(
    text: string,
    private readonly dialect: Dialect
  ) {
    // The values of the function being parsed, by name, if any.
    let scope: Map<string, IRValue> | undefined;
    let signature = '';
    text.split(/\r?\n/).forEach((full, i) => {
      const line = full.replace(dialect.comment, '');
      if (scope === undefined) {
        const nonValue = dialect.nonValue?.exec(line)?.[1];
        if (nonValue !== undefined) {
          this.nonValues.add(nonValue);
        } else if (dialect.functionHeader.test(line)) {
          scope = new Map();
          signature = line.replace(/\s*\{\s*$/, '');
          for (const m of this.names(line)) {
            this.define(scope, signature, m.name, 'parameter', { line: i, start: m.start, end: m.end });
          }
        }
      } else if (line.trimEnd() === '}') {
        scope = undefined;
      } else {
        this.parseBodyLine(line, i, scope, signature);
      }
    });
  }

  /** Returns the occurrence covering column `column` of line `line`, if any. */
  occurrence(line: number, column: number): Occurrence | undefined {
    return this.occurrencesByLine[line]?.find((o) => o.span.start <= column && column <= o.span.end);
  }

  /** Parses `text`, line `line` of the body of the function with values `scope` and `signature`. */
  private parseBodyLine(text: string, line: number, scope: Map<string, IRValue>, signature: string) {
    const label = this.dialect.label.exec(text);
    if (label !== null) {
      const name = this.dialect.labelName(label);
      this.define(scope, signature, name, 'block', { line, start: 0, end: (label[1] ?? '').length });
      return;
    }

    const indent = text.length - text.trimStart().length;
    if (indent === text.length) {
      return;
    }
    const instruction: IRInstruction = { text: text.slice(indent), result: undefined, operands: [] };
    let operandsStart = indent;
    const result = this.names(instruction.text)[0];
    const assignment = result?.start === 0 ? /^\s*=\s*/.exec(instruction.text.slice(result.end)) : null;
    if (result !== undefined && assignment !== null) {
      const name = result.name;
      const span = { line, start: indent, end: indent + name.length };
      instruction.result = this.define(scope, signature, name, 'register', span, instruction);
      operandsStart += result.end + assignment[0].length;
    }

    for (const m of this.names(text.slice(operandsStart))) {
      const value = demand(scope, signature, m.name);
      const span = { line, start: operandsStart + m.start, end: operandsStart + m.end };
      const o: Occurrence = { span, value, instruction };
      value.uses.push(o);
      instruction.operands.push(o);
      this.record(o);
    }
  }

  /** Records that `name` is defined at `span` in `scope`, and returns the value it denotes. */
  private define(
    scope: Map<string, IRValue>,
    signature: string,
    name: string,
    kind: ValueKind,
    span: TextSpan,
    instruction?: IRInstruction
  ): IRValue {
    const value = demand(scope, signature, name);
    value.kind = kind;
    value.definition = { span, value, instruction };
    this.record(value.definition);
    return value;
  }

  /** Returns the local names in `text` that denote values, with their columns. */
  private names(text: string): { name: string; start: number; end: number }[] {
    return [...text.matchAll(this.dialect.name)].flatMap((m) =>
      this.nonValues.has(m[0]) ? [] : [{ name: m[0], start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }]
    );
  }

  /** Adds `o` to the occurrences of its line, which are recorded left to right. */
  private record(o: Occurrence) {
    (this.occurrencesByLine[o.span.line] ??= []).push(o);
  }
}

/** Returns the value named `name` in `scope`, creating it if it was never seen. */
function demand(scope: Map<string, IRValue>, signature: string, name: string): IRValue {
  let v = scope.get(name);
  if (v === undefined) {
    v = { name, kind: 'register', functionSignature: signature, definition: undefined, uses: [] };
    scope.set(name, v);
  }
  return v;
}

/** A value of a slice. */
export interface SliceMember {
  /** The value. */
  value: IRValue;
  /**
   * The signed number of def-use edges between the slicing criterion and `value`: positive in the
   * forward slice, negative in the backward slice, 0 for the criterion.
   */
  distance: number;
  /** The uses of `value` along the slice's def-use edges. */
  uses: Occurrence[];
}

/**
 * The program slice of a value, its criterion: the values it transitively depends on (the backward
 * slice) and the values transitively depending on it (the forward slice), through def-use edges.
 */
export class Slice {
  /** The signed distance of each value of the slice; see `SliceMember.distance`. */
  readonly distance = new Map<IRValue, number>();

  /**
   * The signed distance of each line of the slice: the distance of the use or definition it
   * contains, forward distances taking precedence, 0 for the criterion's definition.
   */
  readonly lineDistance = new Map<number, number>();

  /**
   * Creates the slice of `criterion`, selected at `selection`.
   *
   * Performance: O(n) where n is the number of occurrences in the criterion's function.
   */
  constructor(
    readonly criterion: IRValue,
    readonly selection: Occurrence
  ) {
    const backward = reach(criterion, (v) => (v.definition?.instruction?.operands ?? []).map((o) => o.value));
    const forward = reach(criterion, (v) => v.uses.flatMap((u) => (u.instruction?.result ? [u.instruction.result] : [])));
    for (const [v, d] of backward) {
      this.distance.set(v, -d);
      if (v.definition) {
        this.lineDistance.set(v.definition.span.line, -d);
      }
    }
    for (const [v, d] of forward) {
      this.distance.set(v, d);
      for (const u of v.uses) {
        const old = this.lineDistance.get(u.span.line);
        if (old === undefined || old <= 0 || d + 1 < old) {
          this.lineDistance.set(u.span.line, d + 1);
        }
      }
    }
    if (criterion.definition) {
      this.lineDistance.set(criterion.definition.span.line, 0);
    }
  }

  /** Returns the occurrences of the criterion: its definition, if any, then its uses. */
  get criterionOccurrences(): Occurrence[] {
    const d = this.criterion.definition;
    return d ? [d, ...this.criterion.uses] : [...this.criterion.uses];
  }

  /** Returns the values of the slice with the uses along its edges, the criterion first. */
  members(): SliceMember[] {
    return [...this.distance].map(([value, distance]) => ({
      value,
      distance,
      // A value of the backward slice may have uses outside the slice.
      uses:
        distance >= 0
          ? value.uses
          : value.uses.filter((u) => {
              const r = u.instruction?.result;
              return r !== undefined && (this.distance.get(r) ?? 1) <= 0;
            })
    }));
  }
}

/**
 * Returns the values reached from `start` through `next`, `start` included, each with the smallest
 * number of steps reaching it, in order of steps.
 */
function reach(start: IRValue, next: (v: IRValue) => IRValue[]): Map<IRValue, number> {
  const steps = new Map<IRValue, number>([[start, 0]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const v = queue[i]!;
    for (const w of next(v)) {
      if (!steps.has(w)) {
        steps.set(w, steps.get(v)! + 1);
        queue.push(w);
      }
    }
  }
  return steps;
}
