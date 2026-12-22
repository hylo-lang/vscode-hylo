import * as vscode from 'vscode';
import { type Occurrence, type Slice } from '@hylo-lang/ir-core';
import {
  columnWidth,
  distanceColor,
  hintSVG,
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

/** The color of the slicing criterion. */
const criterionColor = distanceColor(0);

/** What the first lines of the lane column say when there is no slice. */
const hint = ['Double-click a', 'register to show', 'its use-def chain'];

/** The color of `hint`: images cannot use the theme's, and this is legible on light and dark ones. */
const hintColor = '#808080';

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
    d.set('lanes', this.lanes(editor, slice, view));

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
   * Returns the decorations drawing the lanes of `slice`, viewed as `view`, in `editor`, one per
   * line so that the column keeps its width with no slice.
   *
   * Performance: O(n · k) where n is the number of lines and k the number of lanes.
   */
  private lanes(
    editor: vscode.TextEditor,
    slice: Slice | undefined,
    view: SliceView | undefined
  ): vscode.DecorationOptions[] {
    const height = lineHeight(editor);
    const g = laneGeometry(view?.laneCount ?? 0, height);
    const before = {
      width: `${columnWidth}px`,
      height: `${height}px`,
      textDecoration: 'none; vertical-align: top'
    };
    const blank = svgURI(laneSVG([], 0, g, distanceColor));
    const hints = slice
      ? []
      : hint.map((s) => svgURI(hintSVG(s, height, hintColor)));
    return Array.from({ length: editor.document.lineCount }, (_, l) => {
      const m = view?.marks.get(l);
      const distance = slice?.lineDistance.get(l) ?? 0;
      return {
        range: new vscode.Range(l, 0, l, 0),
        renderOptions: {
          // `textDecoration` is not meant for this: it aligns the image with the top of the line.
          before: {
            ...before,
            contentIconPath: m
              ? svgURI(laneSVG(m, distance, g, distanceColor))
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
