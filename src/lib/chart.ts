/**
 * Small chart renderer for <Chart>: a spec (src/data/charts/<id>.json) and a width in, an SVG
 * string out. Runs at build time for the first paint and again in the browser at the real
 * width, so text stays readable on phones. No dependencies.
 */
export type Series = {
  name: string;
  /** Lines: one y per entry of the panel's x (null = gap). Bars: one per category. */
  y: (number | null)[];
  /** Color slot 1–4. Defaults to its position. */
  slot?: number;
  /** Drawn thin and grey: a command or setpoint the other lines are compared with. */
  reference?: boolean;
  /** Mark each value with a dot and join across gaps: a few computed points, not a dense line. */
  points?: boolean;
};
export type Panel = { title?: string; x: (number | string)[]; series: Series[] };
export type Axis = { label: string; unit?: string; min?: number; max?: number; ticks?: number[]; digits?: number };
export type ChartSpec = {
  type: 'line' | 'bar';
  title: string;
  /** Where the numbers come from; shown as a tag on the chart. */
  source: 'Model' | 'Flight data' | 'PyBullet sim' | 'Bench test' | 'GustSim CFD' | 'RoboWorkbench';
  /** One sentence: what the chart shows, for screen readers and the caption fallback. */
  summary: string;
  x: Axis;
  y: Axis;
  /** Dashed limit lines. */
  limits?: { y: number; label: string }[];
  panels: Panel[];
};

export type Frame = { x0: number; x1: number; y0: number; y1: number; panel: number };
export type Rendered = { svg: string; height: number; frames: Frame[]; sx: (panel: number, v: number) => number; sy: (panel: number, v: number) => number };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const slotOf = (panel: Panel, i: number) => panel.series[i]!.slot ?? panel.series.slice(0, i + 1).filter((s) => !s.reference).length;
export const fmt = (v: number, a: Axis) => {
  const d = a.digits ?? (Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2);
  return `${v.toFixed(d)}${a.unit ? (a.unit === '°' ? '°' : ` ${a.unit}`) : ''}`;
};

function niceTicks(lo: number, hi: number, count: number) {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
  return out;
}

/** Panels side by side when there is room, stacked otherwise. */
export function renderChart(spec: ChartSpec, width: number): Rendered {
  const horizontalBars = spec.type === 'bar';
  const cols = !horizontalBars && spec.panels.length > 1 && width >= 640 ? Math.min(spec.panels.length, 2) : 1;
  const gapX = 28;
  const ys = spec.panels.flatMap((p) => p.series.flatMap((s) => s.y.filter((v): v is number => v !== null)));
  const lo = spec.y.min ?? Math.min(0, ...ys), hi = spec.y.max ?? Math.max(...ys, ...(spec.limits ?? []).map((l) => l.y)) * 1.06;
  const frames: Frame[] = [];
  const out: string[] = [];
  let height = 0;

  if (horizontalBars) {
    // Horizontal bars: one group per category, one bar per series, value at the tip.
    const p = spec.panels[0]!;
    const n = p.series.length;
    const label = Math.min(width * 0.34, Math.max(...p.x.map((c) => String(c).length)) * 7.2 + 14);
    const bar = 16, group = n * (bar + 2) + 18;
    const top = spec.limits ? 10 + 15 * spec.limits.length : 8, bottom = 40;
    const x0 = label, x1 = width - 58, y0 = top, y1 = top + p.x.length * group;
    const X = (v: number) => x0 + ((v - lo) / (hi - lo)) * (x1 - x0);
    for (const t of spec.y.ticks ?? niceTicks(lo, hi, Math.max(3, Math.floor((x1 - x0) / 90)))) {
      out.push(`<line class="c-grid" x1="${X(t)}" x2="${X(t)}" y1="${y0}" y2="${y1}"/><text class="c-tick" x="${X(t)}" y="${y1 + 16}" text-anchor="middle">${+t.toFixed(3)}</text>`);
    }
    const values: string[] = [];
    p.x.forEach((cat, c) => {
      const gy = y0 + c * group + 9;
      out.push(`<text class="c-cat" x="${x0 - 10}" y="${gy + (n * (bar + 2)) / 2 + 3}" text-anchor="end">${esc(String(cat))}</text>`);
      p.series.forEach((s, i) => {
        const v = s.y[c];
        if (v === null || v === undefined) return;
        const y = gy + i * (bar + 2), w = Math.max(1, X(v) - x0), r = Math.min(4, w);
        out.push(
          `<g class="c-bar" data-tip="${esc(`${cat} · ${s.name}: ${fmt(v, spec.y)}`)}"><rect class="c-hit" x="${x0}" y="${y - 1}" width="${x1 - x0}" height="${bar + 2}"/><path class="c-fill s${slotOf(p, i)}" d="M${x0} ${y}h${w - r}a${r} ${r} 0 0 1 ${r} ${r}v${bar - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - r)}z"/></g>`,
        );
        values.push(`<text class="c-value" x="${x0 + w + 6}" y="${y + bar / 2 + 4}">${esc(fmt(v, spec.y))}</text>`);
      });
    });
    // One label per row, right-aligned to its line, so they never collide on narrow screens.
    (spec.limits ?? []).forEach((l, i) => {
      const ly = 11 + 15 * i;
      out.push(`<line class="c-limit" x1="${X(l.y)}" x2="${X(l.y)}" y1="${ly - 8}" y2="${y1}"/><text class="c-limit-label" x="${X(l.y) - 6}" y="${ly}" text-anchor="end">${esc(l.label)}</text>`);
    });
    out.push(...values); // above the limit lines
    out.push(`<line class="c-axis" x1="${x0}" x2="${x0}" y1="${y0}" y2="${y1}"/><text class="c-label" x="${x1}" y="${y1 + 34}" text-anchor="end">${esc(spec.y.label)}${spec.y.unit ? ` (${esc(spec.y.unit)})` : ''}</text>`);
    height = y1 + bottom;
    return wrap(out, width, height, frames, () => 0, () => 0);
  }

  const left = 44, right = 12, bottom = 42;
  const pw = (width - (cols - 1) * gapX) / cols;
  const plotH = Math.round(Math.min(300, Math.max(190, pw * 0.5)));
  spec.panels.forEach((p, k) => {
    const top = (p.title ? 42 : 24) + Math.floor(k / cols) * (plotH + bottom + (p.title ? 50 : 30));
    const ox = (k % cols) * (pw + gapX);
    frames.push({ x0: ox + left, x1: ox + pw - right, y0: top, y1: top + plotH, panel: k });
    height = Math.max(height, top + plotH + bottom);
  });
  const xs = (k: number) => spec.panels[k]!.x as number[];
  const xr = (k: number) => [spec.x.min ?? xs(k)[0]!, spec.x.max ?? xs(k).at(-1)!] as const;
  const sx = (k: number, v: number) => {
    const f = frames[k]!, [a, b] = xr(k);
    return f.x0 + ((v - a) / (b - a)) * (f.x1 - f.x0);
  };
  const sy = (k: number, v: number) => {
    const f = frames[k]!;
    return f.y1 - ((v - lo) / (hi - lo)) * (f.y1 - f.y0);
  };
  spec.panels.forEach((p, k) => {
    const f = frames[k]!, [a, b] = xr(k);
    // Axis label above the axis, so it stays horizontal; the panel title sits above that.
    if (p.title) out.push(`<text class="c-title" x="${f.x0}" y="${f.y0 - 28}">${esc(p.title)}</text>`);
    out.push(`<text class="c-label" x="${f.x0 - 36}" y="${f.y0 - 11}">${esc(spec.y.label)}${spec.y.unit ? ` (${esc(spec.y.unit)})` : ''}</text>`);
    for (const t of spec.y.ticks ?? niceTicks(lo, hi, 5))
      out.push(`<line class="${Math.abs(t) < 1e-9 ? 'c-axis' : 'c-grid'}" x1="${f.x0}" x2="${f.x1}" y1="${sy(k, t)}" y2="${sy(k, t)}"/><text class="c-tick" x="${f.x0 - 8}" y="${sy(k, t) + 4}" text-anchor="end">${+t.toFixed(3)}</text>`);
    for (const t of spec.x.ticks ?? niceTicks(a, b, Math.max(3, Math.floor((f.x1 - f.x0) / 80))))
      out.push(`<text class="c-tick" x="${sx(k, t)}" y="${f.y1 + 18}" text-anchor="middle">${+t.toFixed(3)}</text>`);
    out.push(`<text class="c-label" x="${f.x1}" y="${f.y1 + 36}" text-anchor="end">${esc(spec.x.label)}${spec.x.unit ? ` (${esc(spec.x.unit)})` : ''}</text>`);
    for (const l of spec.limits ?? []) out.push(`<line class="c-limit" x1="${f.x0}" x2="${f.x1}" y1="${sy(k, l.y)}" y2="${sy(k, l.y)}"/><text class="c-limit-label" x="${f.x1}" y="${sy(k, l.y) - 6}" text-anchor="end">${esc(l.label)}</text>`);
    out.push(`<clipPath id="clip-@@-${k}"><rect x="${f.x0}" y="${f.y0 - 2}" width="${f.x1 - f.x0}" height="${f.y1 - f.y0 + 4}"/></clipPath><g clip-path="url(#clip-@@-${k})">`);
    p.series.forEach((s, i) => {
      let d = '', pen = false;
      s.y.forEach((v, j) => {
        if (v === null) return void (s.points || (pen = false));
        d += `${pen ? 'L' : 'M'}${sx(k, (p.x as number[])[j]!).toFixed(1)} ${sy(k, v).toFixed(1)}`;
        pen = true;
      });
      out.push(`<path class="c-line ${s.reference ? 'is-ref' : `s${slotOf(p, i)}`}" data-series="${esc(s.name)}" d="${d}"/>`);
      if (s.points)
        s.y.forEach((v, j) => v !== null && out.push(`<circle class="c-point s${slotOf(p, i)}" cx="${sx(k, (p.x as number[])[j]!).toFixed(1)}" cy="${sy(k, v).toFixed(1)}" r="4"/>`));
    });
    out.push('</g>');
  });
  return wrap(out, width, height, frames, sx, sy);
}

let uid = 0;
function wrap(out: string[], width: number, height: number, frames: Frame[], sx: Rendered['sx'], sy: Rendered['sy']): Rendered {
  const id = `${++uid}${Math.random().toString(36).slice(2, 6)}`;
  const svg = `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true">${out.join('').replaceAll('@@', id)}<g class="c-hover"></g></svg>`;
  return { svg, height, frames, sx, sy };
}
