import { IRModule, Slice } from '@hylo-lang/ir-core';
import { describe, expect, test } from 'vitest';
import { defUseGraph } from './def-use-graph';

describe('Def-use graph', () => {
  test('instructions defining nothing are nodes on a single line', () => {
    const text =
      'define void @f(i32 %x) {\n  switch i32 %x, label %d [\n    i32 0, label %d\n  ]\nd:\n  ret void\n}';
    const m = new IRModule(text, 'llvm');
    const g = defUseGraph(m, new Slice(m.values[0]!));
    expect(g.criterion).toBe('%x');
    expect(g.nodes.map((n) => [n.text, n.line, n.distance])).toEqual([
      ['define void @f(i32 %x)', 0, 0],
      ['switch i32 %x, label %d [ i32 0, label %d ]', 1, 1]
    ]);
    expect(g.edges.map((e) => [e.from, e.to])).toEqual([
      ['%x', g.nodes[1]!.id]
    ]);
  });
});
