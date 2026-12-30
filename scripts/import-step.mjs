#!/usr/bin/env node
/**
 * Import a STEP assembly as a web 3D model.
 *
 *   npm run step:import -- path/to/assembly.STEP <model-id> [--up y] [--deflection 0.002] [--ratio 0.5] [--error 0.001]
 *
 * Keeps each part as a named node ("tire-1", "tire-2") for hotspots and motions, and the
 * colors assigned in CAD. Writes the raw GLB to _archive/cad-src/<id>.glb (not committed),
 * then runs `model:optimize` on it. Raise --deflection for a coarser, smaller mesh.
 * --up is the CAD axis that points up: z (default), y or -z.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NodeIO } from '@gltf-transform/core';
import { stepToDocument } from './lib/step.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const FLAGS = ['--deflection', '--ratio', '--error', '--up'];
const flag = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const [input, id] = args.filter((a, i) => !a.startsWith('--') && !FLAGS.includes(args[i - 1]));
if (!input || !id || !/^[a-z0-9-]+$/.test(id) || !fs.existsSync(input)) {
  console.error('Usage: npm run step:import -- <assembly.STEP> <model-id> [--deflection 0.002] [--ratio 0.5] [--error 0.001]');
  process.exit(1);
}

const { doc, names } = await stepToDocument(input, { deflection: Number(flag('--deflection', 0.002)), tree: true, up: flag('--up', 'z') });
console.log(`✓ ${names.length} parts: ${names.join(', ')}`);
const raw = path.join(ROOT, '_archive/cad-src', `${id}.glb`);
fs.mkdirSync(path.dirname(raw), { recursive: true });
await new NodeIO().write(raw, doc);

const res = spawnSync(
  process.execPath,
  [path.join(ROOT, 'scripts/optimize-model.mjs'), raw, id, '--ratio', flag('--ratio', '0.5'), '--error', flag('--error', '0.001')],
  { stdio: 'inherit' },
);
process.exit(res.status ?? 1);
