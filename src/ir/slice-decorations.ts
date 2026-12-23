import * as vscode from 'vscode';
import { type Occurrence, type Slice } from '@hylo-lang/ir-core';
import {
  columnWidth,
  distanceColor,
  laneGeometry,
  laneSVG,
  sliceView,
  type SliceView
} from '@hylo-lang/ir-core/view';

/** A slice picked in a document. */
export interface PickedSlice {
  /** The slice. */
  slice: Slice;
  /** The occurrence of its criterion that was picked. */
  selection: Occurrence;
}

/**
 * What an editor shows: a slice, only the lane column, as after an edit, which clears the slice but
 * should not move the text, or, if undefined, neither.
 */
export type Shown = PickedSlice | 'blank' | undefined;

/** The color of the slicing criterion. */
const criterionColor = distanceColor(0);

/** The time that the lane column takes to slide in or out, in milliseconds. */
const slideDuration = 300;

/** The time between two steps of a slide, in milliseconds. */
const slideStep = 16;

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

  /** The timers of the next steps of the slides in progress. */
  private readonly slides = new Map<vscode.TextEditor, NodeJS.Timeout>();

  /** The width of the lane column of each editor drawn, in pixels. */
  private readonly widths = new WeakMap<vscode.TextEditor, number>();

  /** Shows `shown` in `editor`; the lane column slides from the width it has, if already drawn. */
  show(editor: vscode.TextEditor, shown: Shown) {
    clearTimeout(this.slides.get(editor));
    const picked = shown === 'blank' ? undefined : shown;
    const slice = picked?.slice;
    const view = slice && sliceView(slice);
    const d = new Map<string, vscode.DecorationOptions[]>();
    const add = (key: string, o: vscode.DecorationOptions) => {
      const a = d.get(key);
      if (a === undefined) {
        d.set(key, [o]);
      } else {
        a.push(o);
      }
    };

    if (picked && slice && view) {
      for (let l = 0; l < editor.document.lineCount; l++) {
        if (!slice.lineDistance.has(l)) {
          add('faded', {
            range: new vscode.Range(l, 0, l, Number.MAX_SAFE_INTEGER)
          });
        }
      }
      for (const [o, distance] of view.names) {
        const key =
          distance === 0 ? 'criterion' : this.nameType(distanceColor(distance));
        add(key, { range: range(o) });
      }
      add('selection', { range: range(picked.selection) });
    }

    for (const [k, t] of this.types) {
      if (k !== 'lanes') {
        editor.setDecorations(t, d.get(k) ?? []);
      }
    }
    const end = shown ? columnWidth : 0;
    const start = reducesMotion() ? end : (this.widths.get(editor) ?? end);
    this.slide(editor, slice, view, start, end, Date.now());
  }

  /**
   * Shows the step of a slide of the lane column from `start` to `end` pixels wide that started at
   * time `time`, and then the next ones; the column has the lanes of `slice`, viewed as `view`.
   *
   * A CSS transition would leave the cursor, the selection and the underlines behind, as the editor
   * only measures where they are when decorations change.
   */
  private slide(
    editor: vscode.TextEditor,
    slice: Slice | undefined,
    view: SliceView | undefined,
    start: number,
    end: number,
    time: number
  ) {
    const remaining = 1 - Math.min(1, (Date.now() - time) / slideDuration);
    const width = Math.round(end + (start - end) * remaining ** 3);
    this.widths.set(editor, width);
    if (width === end) {
      this.slides.delete(editor);
      this.showLanes(editor, slice, view, width);
    } else {
      // Lines partly visible, above and below, are not in `visibleRanges`.
      const last = editor.document.lineCount - 1;
      const ranges = editor.visibleRanges.map(
        ({ start: { line: a }, end: { line: b } }) =>
          new vscode.Range(Math.max(0, a - 1), 0, Math.min(last, b + 1), 0)
      );
      this.showLanes(editor, slice, view, width, ranges);
      const next = () => this.slide(editor, slice, view, start, end, time);
      this.slides.set(editor, setTimeout(next, slideStep));
    }
  }

  /** Removes all decorations from `editor`. */
  clear(editor: vscode.TextEditor) {
    clearTimeout(this.slides.get(editor));
    this.slides.delete(editor);
    this.widths.delete(editor);
    for (const t of this.types.values()) {
      editor.setDecorations(t, []);
    }
  }

  dispose() {
    for (const t of this.slides.values()) {
      clearTimeout(t);
    }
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
   * Shows the lane column in `editor`, `width` pixels wide, with the lanes of `slice`, viewed as
   * `view`, if any: one decoration per line, only those in `ranges` if given.
   *
   * Performance: O(n · k) where n is the number of lines and k the number of lanes.
   */
  private showLanes(
    editor: vscode.TextEditor,
    slice: Slice | undefined,
    view: SliceView | undefined,
    width: number,
    ranges: readonly vscode.Range[] = [
      new vscode.Range(0, 0, editor.document.lineCount - 1, 0)
    ]
  ) {
    const height = lineHeight(editor);
    const g = laneGeometry(view?.laneCount ?? 0, height);
    const before = {
      width: `${width}px`,
      height: `${height}px`,
      // `textDecoration` is not meant for this: it aligns the image with the top of the line, and
      // cuts it to the width.
      textDecoration: 'none; vertical-align: top; overflow: hidden'
    };
    const blank = svgURI(laneSVG([], 0, g, distanceColor));
    const lanes: vscode.DecorationOptions[] = [];
    for (const r of width > 0 ? ranges : []) {
      for (let l = r.start.line; l <= r.end.line; l++) {
        const m = view?.marks.get(l);
        const distance = slice?.lineDistance.get(l) ?? 0;
        const contentIconPath = m
          ? svgURI(laneSVG(m, distance, g, distanceColor))
          : blank;
        lanes.push({
          range: new vscode.Range(l, 0, l, 0),
          renderOptions: { before: { ...before, contentIconPath } }
        });
      }
    }
    editor.setDecorations(this.types.get('lanes')!, lanes);
  }
}

/** Returns `true` iff the user asked the editor not to animate its interface. */
function reducesMotion(): boolean {
  const config = vscode.workspace.getConfiguration('workbench');
  return config.get('reduceMotion') === 'on';
}

/** Returns the editor range of `o`. */
export function range(o: {
  line: number;
  start: number;
  end: number;
}): vscode.Range {
  return new vscode.Range(o.line, o.start, o.line, o.end);
}

/** Returns a data URI holding `svg`. */
function svgURI(svg: string): vscode.Uri {
  // Base64 keeps `#`, quotes and `%` out of the URI, which the editor would otherwise mangle.
  return vscode.Uri.parse(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
}

/** Returns the height of a line of `editor`, in pixels, as the editor computes it. */
function lineHeight(editor: vscode.TextEditor): number {
  const config = vscode.workspace.getConfiguration('editor', editor.document);
  const fontSize = config.get<number>('fontSize', 14);
  const setting = config.get<number>('lineHeight', 0);
  if (setting === 0) {
    return Math.round(fontSize * (process.platform === 'darwin' ? 1.5 : 1.35));
  } else if (setting < 8) {
    return Math.round(fontSize * setting);
  } else {
    return Math.round(setting);
  }
}

/** Returns `hex`, a `#rrggbb` color, with opacity `alpha`. */
function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
