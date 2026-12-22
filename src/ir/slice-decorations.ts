import * as vscode from 'vscode';
import { laneLayout, type Occurrence, type Slice } from '@hylo-lang/ir-core';
import { criterionColor, distanceColor, withAlpha } from './distance-colors';
import {
  LaneGeometry,
  LaneMark,
  columnWidth,
  hintSVG,
  laneSVG,
  lineHeight,
  svgURI
} from './lane-svg';

/** A slice picked in a document. */
export interface PickedSlice {
  /** The slice. */
  slice: Slice;
  /** The occurrence of its criterion that was picked. */
  selection: Occurrence;
}

/** The number of lanes at full spacing; the lane column is always this wide. */
const laneSlots = 10;

/** The spacing between lanes when there is room, in pixels. */
const laneSpacing = 8;

/** The smallest spacing between lanes, in pixels, used when a slice needs more than `laneSlots`. */
const minLaneSpacing = 4;

/** What the first lines of the lane column say when there is no slice. */
const hint = ['Double-click a', 'register to show', 'its use-def chain'];

/**
 * Shows slices in editors: the names of each slice underlined in the color of their distance from
 * the criterion, the criterion boxed, the selected name emphasized, the lines outside the slice
 * faded, and def-use edges drawn as lanes in a column left of the code.
 */
export class SliceDecorations implements vscode.Disposable {
  /** The decoration types, by key; those keyed by color are created on demand. */
  private readonly types = new Map<string, vscode.TextEditorDecorationType>([
    ['faded', vscode.window.createTextEditorDecorationType({ opacity: '0.5' })],
    [
      'criterion',
      vscode.window.createTextEditorDecorationType({
        border: `1.5px solid ${criterionColor}`,
        borderRadius: '3px',
        backgroundColor: withAlpha(criterionColor, 0.22)
      })
    ],
    [
      'selection',
      vscode.window.createTextEditorDecorationType({
        backgroundColor: withAlpha(criterionColor, 0.42),
        fontWeight: 'bold'
      })
    ],
    ['lanes', vscode.window.createTextEditorDecorationType({})]
  ]);

  /** Shows `picked` in `editor`, or how to pick a slice if `picked` is undefined. */
  show(editor: vscode.TextEditor, picked: PickedSlice | undefined) {
    const slice = picked?.slice;
    const d = new Map<string, vscode.DecorationOptions[]>();
    const add = (key: string, o: vscode.DecorationOptions) => {
      const a = d.get(key);
      if (a === undefined) {
        d.set(key, [o]);
      } else {
        a.push(o);
      }
    };

    if (picked !== undefined && slice !== undefined) {
      for (let l = 0; l < editor.document.lineCount; l++) {
        if (!slice.lineDistance.has(l)) {
          add('faded', {
            range: new vscode.Range(l, 0, l, Number.MAX_SAFE_INTEGER)
          });
        }
      }
      for (const m of slice.members) {
        if (m.distance !== 0) {
          const key = this.nameType(distanceColor(m.distance));
          for (const o of m.value.definition
            ? [m.value.definition, ...m.uses]
            : m.uses) {
            add(key, { range: range(o) });
          }
        }
      }
      for (const o of slice.criterion.occurrences) {
        add('criterion', { range: range(o) });
      }
      add('selection', { range: range(picked.selection) });
    }
    d.set('lanes', this.lanes(editor, slice));

    for (const [k, t] of this.types) {
      editor.setDecorations(t, d.get(k) ?? []);
    }
  }

  /** Removes all decorations from `editor`. */
  clear(editor: vscode.TextEditor) {
    for (const t of this.types.values()) {
      editor.setDecorations(t, []);
    }
  }

  dispose() {
    for (const t of this.types.values()) {
      t.dispose();
    }
  }

  /** Returns the key of the type underlining names in `color`, creating the type if needed. */
  private nameType(color: string): string {
    const key = `name:${color}`;
    if (!this.types.has(key)) {
      const t = vscode.window.createTextEditorDecorationType({
        borderWidth: '0 0 2px 0',
        borderStyle: 'solid',
        borderColor: color,
        borderRadius: '2px',
        backgroundColor: withAlpha(color, 0.1)
      });
      this.types.set(key, t);
    }
    return key;
  }

  /**
   * Returns the decorations drawing the lanes of `slice` in `editor`, one per line so that the
   * column keeps its width with no slice.
   *
   * Performance: O(n · k) where n is the number of lines and k the number of lanes.
   */
  private lanes(
    editor: vscode.TextEditor,
    slice: Slice | undefined
  ): vscode.DecorationOptions[] {
    const width = laneSlots * laneSpacing;
    const layout = slice
      ? laneLayout(slice, Math.floor(width / minLaneSpacing))
      : { lanes: [], count: 0 };
    const fits = layout.count <= laneSlots;
    const g: LaneGeometry = {
      laneCount: fits ? laneSlots : layout.count,
      laneSpacing: fits ? laneSpacing : width / layout.count,
      stubLength: 14,
      lineHeight: lineHeight(editor)
    };

    const marks = new Map<number, LaneMark[]>();
    for (const { member, index, first, last } of layout.lanes) {
      const events = new Map<number, LaneMark['event']>(
        member.uses.map((u) => [u.line, 'use'])
      );
      if (member.value.definition) {
        events.set(member.value.definition.line, 'definition');
      }
      for (let l = first; l <= last; l++) {
        const m: LaneMark = {
          index,
          color: distanceColor(member.distance),
          strokeWidth: member.distance === 0 ? 2.2 : 1.5,
          up: l > first,
          down: l < last,
          event: events.get(l)
        };
        const row = marks.get(l);
        if (row === undefined) {
          marks.set(l, [m]);
        } else {
          row.push(m);
        }
      }
    }

    const before = {
      width: `${columnWidth(g)}px`,
      height: `${g.lineHeight}px`,
      textDecoration: 'none; vertical-align: top'
    };
    const blank = svgURI(laneSVG([], g, ''));
    const hints = slice ? [] : hint.map((s) => svgURI(hintSVG(s, g)));
    return Array.from({ length: editor.document.lineCount }, (_, l) => {
      const m = marks.get(l);
      const color = distanceColor(slice?.lineDistance.get(l) ?? 0);
      return {
        range: new vscode.Range(l, 0, l, 0),
        renderOptions: {
          // `textDecoration` is not meant for this: it aligns the image with the top of the line.
          before: {
            ...before,
            contentIconPath: m
              ? svgURI(laneSVG(m, g, color))
              : (hints[l] ?? blank)
          }
        }
      };
    });
  }
}

/** Returns the editor range of `o`. */
export function range(o: {
  line: number;
  start: number;
  end: number;
}): vscode.Range {
  return new vscode.Range(o.line, o.start, o.line, o.end);
}
