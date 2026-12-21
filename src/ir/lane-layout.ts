// Places the lanes of a slice like a layered graph turned sideways.
//
// This module does not depend on `vscode`, so it can be exercised from plain Node.

import { IRValue, Slice, SliceMember } from './ir-model';

/** A member of a slice drawn in a lane, spanning lines `first...last`. */
export interface Lane {
  /** The member drawn. */
  member: SliceMember;
  /** The position of the lane, 0 being the closest to the code. */
  index: number;
  /** The first line of the lane. */
  first: number;
  /** The last line of the lane. */
  last: number;
}

/**
 * Returns the lanes of `slice` ordered from left to right by signed distance, and their number.
 *
 * The farthest values of the backward slice are leftmost and the farthest values of the forward
 * slice closest to the code. Values at the same distance whose spans do not overlap share a lane;
 * otherwise they are ordered by the lane of their neighbor toward the criterion, keeping subtrees
 * together. At most `maxLanes` lanes are used, the farthest distances being dropped first. Values
 * spanning a single line have no lane.
 *
 * Performance: O(n · k) where n is the number of values of the slice and k the number of lanes.
 */
export function laneLayout(slice: Slice, maxLanes: number): { lanes: Lane[]; count: number } {
  // The lanes of each signed distance, with their position within the distance.
  const levels = new Map<number, (Lane & { sublane: number })[]>();
  for (const member of slice.members()) {
    const lines = member.uses.map((u) => u.span.line);
    if (member.value.definition) {
      lines.push(member.value.definition.span.line);
    }
    if (lines.length > 1) {
      const lane = { member, index: 0, first: Math.min(...lines), last: Math.max(...lines), sublane: 0 };
      const level = levels.get(member.distance);
      if (level === undefined) {
        levels.set(member.distance, [lane]);
      } else {
        level.push(lane);
      }
    }
  }

  // Fill distances outward from the criterion, so that each value's neighbor is placed first.
  const sublaneOf = new Map<IRValue, number>();
  const widths = new Map<number, number>();
  const distances = [...levels.keys()];
  const reach = Math.max(0, ...distances.map(Math.abs));
  for (const d of [0, ...Array.from({ length: reach }, (_, i) => [i + 1, -i - 1]).flat()]) {
    const level = levels.get(d) ?? [];
    const key = (l: Lane) => neighborSublane(slice, l.member, sublaneOf);
    level.sort((a, b) => key(a) - key(b) || a.first - b.first);
    const occupied: Lane[][] = [];
    for (const l of level) {
      let k = 0;
      while ((occupied[k] ?? []).some((o) => l.first <= o.last && o.first <= l.last)) {
        k++;
      }
      (occupied[k] ??= []).push(l);
      l.sublane = k;
      sublaneOf.set(l.member.value, k);
    }
    widths.set(d, occupied.length);
  }

  // Drop the farthest distances until the lanes fit.
  let from = Math.min(0, ...distances);
  let to = Math.max(0, ...distances);
  const count = () => Array.from({ length: to - from + 1 }, (_, i) => widths.get(from + i) ?? 0).reduce((a, b) => a + b, 0);
  while (count() > maxLanes && from < to) {
    if (to > -from) {
      to--;
    } else {
      from++;
    }
  }

  // Number positions from the left; in the backward slice, sublane 0 is next to the criterion.
  const total = count();
  const lanes: Lane[] = [];
  let left = 0;
  for (let d = from; d <= to; d++) {
    const width = widths.get(d) ?? 0;
    for (const l of levels.get(d) ?? []) {
      l.index = total - 1 - left - (d < 0 ? width - 1 - l.sublane : l.sublane);
      lanes.push(l);
    }
    left += width;
  }
  return { lanes, count: total };
}

/**
 * Returns the smallest sublane among the neighbors of `m` one edge closer to the criterion of
 * `slice`, according to `sublaneOf`, or 0 if none is placed.
 */
function neighborSublane(slice: Slice, m: SliceMember, sublaneOf: Map<IRValue, number>): number {
  const closer = m.distance - Math.sign(m.distance);
  const neighbors =
    m.distance > 0
      ? (m.value.definition?.instruction?.operands ?? []).map((o) => o.value)
      : m.uses.flatMap((u) => (u.instruction?.result ? [u.instruction.result] : []));
  const placed = neighbors.flatMap((n) => {
    const k = sublaneOf.get(n);
    return k !== undefined && slice.distance.get(n) === closer ? [k] : [];
  });
  return placed.length > 0 ? Math.min(...placed) : 0;
}
