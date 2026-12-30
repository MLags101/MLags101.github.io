#!/usr/bin/env node
/**
 * Checks the /projects tile packer (src/lib/bento.ts): npm run bento:check
 * No gaps or overlaps, date order kept, and more importance never means a smaller tile —
 * for every category and tool filter, and for random score lists.
 */
import fs from 'node:fs';
import { parse } from 'yaml';
import { pack, tileScore, COLUMNS } from '../src/lib/bento.ts';

const read = (f) => parse(fs.readFileSync(new URL(`../src/data/${f}.yaml`, import.meta.url), 'utf8'));
const month = (s) => { const [y, m] = String(s).split('-').map(Number); return y * 12 + m; };
const all = Object.entries(read('projects')).map(([id, p]) => ({ id, ...p }));
const newest = Math.max(...all.map((p) => month(p.end ?? p.start)));
const at = (p) => (p.end ? month(p.end) : Infinity);
const projects = all.sort((a, b) => at(b) - at(a) || (b.order ?? 0) - (a.order ?? 0) || String(b.start).localeCompare(String(a.start)));
const score = (p, bump = 0) => tileScore(p.end ? newest - month(p.end) : 0, Math.min(3, (p.importance ?? 0) + bump));

let layouts = 0;
const fail = (msg) => { console.error(`FAIL ${msg}`); process.exit(1); };
function check(name, scores) {
  for (const cols of COLUMNS) {
    const rects = pack(scores, cols);
    layouts++;
    if (rects.length !== scores.length) fail(`${name}/${cols}: ${rects.length} tiles for ${scores.length} projects`);
    const cells = new Set();
    let rows = 0;
    for (const { x, y, w, h } of rects) {
      rows = Math.max(rows, y + h);
      for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) {
        if (i >= cols || cells.has(`${i},${j}`)) fail(`${name}/${cols}: overlap or overflow at ${i},${j}`);
        cells.add(`${i},${j}`);
      }
    }
    if (cells.size !== rows * cols) fail(`${name}/${cols}: ${rows * cols - cells.size} empty cells`);
    rects.forEach((r, i) => {
      const p = rects[i - 1];
      if (p && (r.y < p.y || (r.y === p.y && r.x < p.x))) fail(`${name}/${cols}: tile ${i} is placed before tile ${i - 1}`);
    });
  }
}
const grows = (name, scores, i, more) => {
  for (const cols of COLUMNS) {
    const area = (s) => { const r = pack(s, cols)[i]; return r.w * r.h; };
    if (area(scores.with(i, more)) < area(scores)) fail(`${name}/${cols}: tile ${i} shrinks when its score goes up`);
  }
};

const skills = Object.entries(read('skills'));
const sets = [['all', projects]];
for (const c of new Set(all.map((p) => p.category))) sets.push([c, projects.filter((p) => p.category === c)]);
for (const [id, s] of skills) for (const [name, list] of sets.slice(0, 6)) sets.push([`${id}+${name}`, list.filter((p) => s.projects?.includes(p.id))]);
for (const [name, list] of sets) {
  const scores = list.map((p) => score(p));
  check(name, scores);
  list.forEach((p, i) => { for (const b of [1, 2, 3]) grows(name, scores, i, score(p, b)); });
}
for (let n = 1; n <= 40; n++) {
  const scores = Array.from({ length: n }, (_, i) => ((i * 7919 + n * 104729) % 500) / 100);
  check(`random ${n}`, scores);
  grows(`random ${n}`, scores, n >> 1, scores[n >> 1] + 1);
}
console.log(`PASS ${layouts} layouts: no gaps, no overlaps, date order kept, importance never shrinks a tile`);
if (process.argv.includes('--print')) pack(projects.map((p) => score(p)), 12).forEach((r, i) => console.log(projects[i].id.padEnd(22), score(projects[i]).toFixed(2), `${r.w}x${r.h}`, `@${r.x},${r.y}`));
