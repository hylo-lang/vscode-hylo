import * as vscode from 'vscode';

/** What a lane draws on one line. */
export interface LaneMark {
  /** The position of the lane, 0 being the closest to the code. */
  index: number;
  /** The stroke color, as `#rrggbb`. */
  color: string;
  /** The stroke width, in pixels. */
  strokeWidth: number;
  /** `true` iff the lane continues to the line above. */
  up: boolean;
  /** `true` iff the lane continues to the line below. */
  down: boolean;
  /** What the line does with the lane's value, if anything. */
  event: 'definition' | 'use' | undefined;
}

/** The geometry of the lane column. */
export interface LaneGeometry {
  /** The number of lanes. */
  laneCount: number;
  /** The distance between two lanes, in pixels. */
  laneSpacing: number;
  /** The space between the closest lane and the code, in pixels. */
  stubLength: number;
  /** The height of a line, in pixels. */
  lineHeight: number;
}

/** Returns the width of the lane column described by `g`, in pixels. */
export function columnWidth(g: LaneGeometry): number {
  return g.laneCount * g.laneSpacing + g.stubLength;
}

/**
 * Returns an SVG drawing `marks` on one line of a lane column described by `g`, with an arrowhead
 * in `arrowColor` if the line uses a lane's value.
 *
 * A definition is a dot on its lane. A use joins its lane to the code, and the lanes it crosses
 * are broken around it.
 */
export function laneSVG(
  marks: readonly LaneMark[],
  g: LaneGeometry,
  arrowColor: string
): string {
  const w = columnWidth(g);
  const h = g.lineHeight;
  const mid = h / 2;
  const x = (index: number) =>
    w - g.stubLength - index * g.laneSpacing - g.laneSpacing / 2;
  const radius = Math.min(4, g.laneSpacing / 2);
  const gap = 3;
  const tip = w - 1;

  const uses = marks.filter((m) => m.event === 'use');
  const outermostUse = Math.max(-1, ...uses.map((m) => m.index));
  const parts: string[] = [];
  const stroke = (d: string, m: LaneMark) =>
    parts.push(
      `<path d="${d}" stroke="${m.color}" stroke-width="${m.strokeWidth}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
    );

  for (const m of marks) {
    const lx = x(m.index);
    if (m.event === 'use') {
      const end = tip - 6;
      if (m.up && m.down) {
        stroke(`M${lx} 0V${h}M${lx} ${mid}H${end}`, m);
      } else if (m.up) {
        stroke(
          `M${lx} 0V${mid - radius}Q${lx} ${mid} ${lx + radius} ${mid}H${end}`,
          m
        );
      } else if (m.down) {
        stroke(
          `M${end} ${mid}H${lx + radius}Q${lx} ${mid} ${lx} ${mid + radius}V${h}`,
          m
        );
      } else {
        stroke(`M${lx} ${mid}H${end}`, m);
      }
    } else if (m.index < outermostUse && m.up && m.down) {
      stroke(`M${lx} 0V${mid - gap}M${lx} ${mid + gap}V${h}`, m);
    } else if (m.up || m.down) {
      stroke(`M${lx} ${m.up ? 0 : mid}V${m.down ? h : mid}`, m);
    }
  }
  if (uses.length > 0) {
    parts.push(
      `<path d="M${tip} ${mid}L${tip - 6} ${mid - 3.2}L${tip - 4.3} ${mid}L${tip - 6} ${mid + 3.2}Z" fill="${arrowColor}" stroke="${arrowColor}" stroke-width="0.6" stroke-linejoin="round"/>`
    );
  }
  for (const m of marks) {
    if (m.event === 'definition') {
      parts.push(
        `<circle cx="${x(m.index)}" cy="${mid}" r="3.1" fill="${m.color}"/>`
      );
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${parts.join('')}</svg>`;
}

/** Returns an SVG writing `text` on one line of a lane column described by `g`. */
export function hintSVG(text: string, g: LaneGeometry): string {
  const w = columnWidth(g);
  const h = g.lineHeight;
  // Images cannot use the colors of the theme; this gray is legible on light and dark ones.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><text x="2" y="${h / 2}" dominant-baseline="central" font-family="sans-serif" font-size="10" fill="#808080">${text}</text></svg>`;
}

/** Returns a data URI holding `svg`. */
export function svgURI(svg: string): vscode.Uri {
  // Base64 keeps `#`, quotes and `%` out of the URI, which the editor would otherwise mangle.
  return vscode.Uri.parse(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
}

/** Returns the height of a line of `editor`, in pixels, as the editor computes it. */
export function lineHeight(editor: vscode.TextEditor): number {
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
