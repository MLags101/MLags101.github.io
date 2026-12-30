/**
 * STEP → glTF document. Shared by import-pcb.mjs (a populated board, flat list of meshes)
 * and import-step.mjs (a CAD assembly, one named node per part).
 */
import fs from 'node:fs';
import { Document, getBounds } from '@gltf-transform/core';

const clean = (name) => (name && !/^Open CASCADE/i.test(name) ? name.trim() : '');

/**
 * @param {string} file STEP path
 * @param {{ deflection?: number, angular?: number, tree?: boolean, up?: 'y' | 'z' | '-z' }} [opts]
 *   deflection: mesh tolerance as a fraction of the model size (bigger = coarser)
 *   up: which STEP axis points up (SolidWorks assemblies are often Y-up, Altium boards Z-up)
 *   tree: keep the assembly's parts as named nodes ("tire-1", "tire-2"), for hotspots and motions
 */
export async function stepToDocument(file, { deflection = 0.002, angular = 0.5, tree = false, up = 'z' } = {}) {
  const { default: occtimportjs } = await import('occt-import-js');
  const occt = await occtimportjs();
  const r = occt.ReadStepFile(new Uint8Array(fs.readFileSync(file)), {
    linearUnit: 'meter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: deflection,
    angularDeflection: angular,
  });
  if (!r.success) throw new Error(`STEP import failed: ${file}`);

  if (!r.meshes.some((m) => m.index?.array.length)) throw new Error('No triangles came out. The file is probably too big for this reader: see "Large assemblies" in docs/3D-MODELS.md');

  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene();
  // glTF is Y-up.
  const h = Math.SQRT1_2;
  const turn = { z: [-h, 0, 0, h], '-z': [h, 0, 0, h], y: [0, 0, 0, 1] }[up];
  const root = doc.createNode(tree ? 'assembly' : 'board').setRotation(turn);
  scene.addChild(root);

  const mats = new Map();
  const material = (rgb) => {
    const key = rgb.map((x) => x.toFixed(3)).join(',');
    if (!mats.has(key)) mats.set(key, doc.createMaterial(`c${mats.size}`).setBaseColorFactor([...rgb, 1]).setRoughnessFactor(0.55).setMetallicFactor(0));
    return mats.get(key);
  };
  const vec3 = (a) => doc.createAccessor().setType('VEC3').setArray(new Float32Array(a)).setBuffer(buffer);
  const GREY = [0.6, 0.62, 0.65];

  /** One primitive per face color, so parts colored face by face keep their colors. */
  const addPrimitives = (mesh, m) => {
    const position = vec3(m.attributes.position.array);
    const normal = m.attributes.normal ? vec3(m.attributes.normal.array) : null;
    const byColor = new Map();
    const push = (rgb, first, last) => {
      const key = rgb.join(',');
      if (!byColor.has(key)) byColor.set(key, { rgb, idx: [] });
      const { idx } = byColor.get(key);
      for (let i = first * 3; i < (last + 1) * 3; i++) idx.push(m.index.array[i]);
    };
    const base = m.color ?? GREY;
    const faces = tree ? (m.brep_faces ?? []) : [];
    if (faces.some((f) => f.color)) for (const f of faces) push(f.color ?? base, f.first, f.last);
    else push(base, 0, m.index.array.length / 3 - 1);
    for (const { rgb, idx } of byColor.values()) {
      const prim = doc
        .createPrimitive()
        .setAttribute('POSITION', position)
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(buffer))
        .setMaterial(material(rgb));
      if (normal) prim.setAttribute('NORMAL', normal);
      mesh.addPrimitive(prim);
    }
  };

  if (!tree) {
    r.meshes.forEach((m, i) => {
      const mesh = doc.createMesh();
      addPrimitives(mesh, m);
      root.addChild(doc.createNode(clean(m.name) || `part-${i}`).setMesh(mesh));
    });
    return { doc, parts: r.meshes.length };
  }

  // Assembly: the first level that branches is the list of parts. Everything under a part
  // is merged into one node, numbered when the same part appears more than once.
  let top = r.root;
  while (top.children.length === 1 && !top.meshes.length) top = top.children[0];
  const gather = (n) => [...n.meshes, ...n.children.flatMap(gather)];
  const seen = new Map();
  const names = [];
  const nodes = [...top.children, ...(top.meshes.length ? [{ name: top.name, meshes: top.meshes, children: [] }] : [])];
  for (const n of nodes) {
    const ids = gather(n);
    if (!ids.length) continue;
    const base = clean(n.name) || clean(r.meshes[ids[0]].name) || 'part';
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const mesh = doc.createMesh();
    for (const i of ids) addPrimitives(mesh, r.meshes[i]);
    const name = `${base}-${count}`;
    root.addChild(doc.createNode(name).setMesh(mesh));
    names.push(name);
  }
  // CAD origins can sit far from the part; put the assembly's center on the origin.
  const { min, max } = getBounds(scene);
  root.setTranslation([0, 1, 2].map((k) => -(min[k] + max[k]) / 2));
  return { doc, parts: names.length, names };
}
