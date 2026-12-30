/**
 * Tile layout for /projects: newest first, bigger tiles for recent or important projects.
 *
 * The grid is a stack of full-width bands. Each band is one of the templates below, whose
 * slots tile it exactly, so there are never gaps or overlaps. `pack` hands the projects to the
 * slots in order and picks the bands whose slot sizes come closest to the sizes asked for.
 * Pure and dependency-free: it runs at build time and again in the browser after filtering.
 */
export type Rect = { x: number; y: number; w: number; h: number };
export type Columns = 12 | 6 | 2;

/** Slot = [x, y, w, h] in grid cells, listed in reading order (top to bottom, then left to right). */
type Slot = readonly [number, number, number, number];
const TEMPLATES: Record<Columns, readonly (readonly Slot[])[]> = {
  12: [
    [[0, 0, 12, 4]],
    [[0, 0, 6, 4], [6, 0, 6, 4]],
    [[0, 0, 7, 4], [7, 0, 5, 4]],
    [[0, 0, 5, 3], [5, 0, 7, 3]],
    [[0, 0, 7, 4], [7, 0, 5, 2], [7, 2, 5, 2]],
    [[0, 0, 5, 2], [5, 0, 7, 4], [0, 2, 5, 2]],
    [[0, 0, 4, 3], [4, 0, 4, 3], [8, 0, 4, 3]],
    [[0, 0, 5, 3], [5, 0, 4, 3], [9, 0, 3, 3]],
    [[0, 0, 6, 3], [6, 0, 3, 3], [9, 0, 3, 3]],
    [[0, 0, 3, 3], [3, 0, 3, 3], [6, 0, 6, 3]],
    [[0, 0, 5, 4], [5, 0, 4, 2], [9, 0, 3, 4], [5, 2, 4, 2]],
    [[0, 0, 4, 2], [4, 0, 5, 4], [9, 0, 3, 2], [0, 2, 4, 2], [9, 2, 3, 2]],
    [[0, 0, 3, 2], [3, 0, 3, 2], [6, 0, 3, 2], [9, 0, 3, 2]],
    [[0, 0, 4, 2], [4, 0, 4, 2], [8, 0, 4, 2]],
    [[0, 0, 6, 4], [6, 0, 3, 2], [9, 0, 3, 2], [6, 2, 3, 2], [9, 2, 3, 2]],
    [[0, 0, 3, 2], [3, 0, 3, 2], [6, 0, 6, 4], [0, 2, 3, 2], [3, 2, 3, 2]],
  ],
  6: [
    [[0, 0, 6, 4]],
    [[0, 0, 3, 3], [3, 0, 3, 3]],
    [[0, 0, 4, 3], [4, 0, 2, 3]],
    [[0, 0, 2, 2], [2, 0, 4, 2]],
    [[0, 0, 3, 2], [3, 0, 3, 2]],
    [[0, 0, 4, 4], [4, 0, 2, 2], [4, 2, 2, 2]],
    [[0, 0, 2, 2], [2, 0, 4, 4], [0, 2, 2, 2]],
    [[0, 0, 2, 2], [2, 0, 2, 2], [4, 0, 2, 2]],
  ],
  2: [
    [[0, 0, 2, 3]],
    [[0, 0, 2, 2]],
    [[0, 0, 1, 2], [1, 0, 1, 2]],
    [[0, 0, 1, 4], [1, 0, 1, 2], [1, 2, 1, 2]],
  ],
};
/** Wanted area at score 0 and at the highest useful score, in grid cells. */
const AREA: Record<Columns, readonly [number, number]> = { 12: [6, 28], 6: [4, 16], 2: [2, 6] };
const TOP_SCORE = 5;
/** Months for the recency part of the score to halve. */
const HALF_LIFE = 9;
/** Discourages the same band twice in a row. */
const REPEAT = 30;

/** Months behind the newest project (0 = newest or ongoing) plus importance 0–3 → 0…5. */
export const tileScore = (monthsBehind: number, importance = 0) => 2 * 2 ** (-Math.max(0, monthsBehind) / HALF_LIFE) + importance;

/** Lay out tiles with these scores, in this order. */
export function pack(scores: readonly number[], columns: Columns): Rect[] {
  const templates = TEMPLATES[columns];
  const [min, max] = AREA[columns];
  // Targets don't depend on each other, so raising one score can only keep or grow that tile.
  const want = scores.map((s) => min + (Math.min(s, TOP_SCORE) / TOP_SCORE) * (max - min));
  const n = scores.length, T = templates.length;
  const scale = ((max - min) / 22) ** 2;
  // cost[i][t]: cheapest layout of tiles i… when the band above used template t (T = none).
  const cost = Array.from({ length: n + 1 }, () => new Array<number>(T + 1).fill(Infinity));
  const pick = Array.from({ length: n + 1 }, () => new Array<number>(T + 1).fill(-1));
  cost[n]!.fill(0);
  for (let i = n - 1; i >= 0; i--) {
    const own = templates.map((slots, t) =>
      i + slots.length > n ? Infinity : slots.reduce((sum, [, , w, h], k) => sum + (w * h - want[i + k]!) ** 2, 0) + cost[i + slots.length]![t]!,
    );
    for (let prev = 0; prev <= T; prev++)
      own.forEach((c, t) => {
        const total = c + (t === prev ? REPEAT * scale : 0);
        if (total < cost[i]![prev]!) {
          cost[i]![prev] = total;
          pick[i]![prev] = t;
        }
      });
  }
  const out: Rect[] = [];
  let top = 0, prev = T;
  while (out.length < n) {
    const t = pick[out.length]![prev]!;
    const slots = templates[t]!;
    for (const [x, y, w, h] of slots) out.push({ x, y: top + y, w, h });
    top += Math.max(...slots.map(([, y, , h]) => y + h));
    prev = t;
  }
  return out;
}

export const COLUMNS: readonly Columns[] = [12, 6, 2];

/** Grid position for every breakpoint as CSS custom properties, read by ProjectTile.astro. */
export function gridVars(rects: Record<Columns, Rect>) {
  return Object.fromEntries(COLUMNS.map((c) => {
    const { x, y, w, h } = rects[c];
    return [`--a${c}`, `${y + 1} / ${x + 1} / span ${h} / span ${w}`];
  }));
}
