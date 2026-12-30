"""STEP assembly to GLB with native OpenCASCADE, for files too large for `npm run step:import`.

    uv run --with "cadquery-ocp-novtk<8" --with numpy scripts/step-to-glb.py big.STEP _archive/cad-src/<id>.glb --up y
    npm run model:optimize -- _archive/cad-src/<id>.glb <id> --ratio 0.35 --error 0.002

Same result as step:import: one named node per part ("motor-1", "motor-2") and the CAD colors.
--tol is the mesh tolerance in mm (bigger = coarser) and --up the CAD axis that points up.
"""
import argparse
import json
import struct
from collections import Counter, defaultdict

import numpy as np
from OCP.BRep import BRep_Tool
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.IFSelect import IFSelect_RetDone
from OCP.Quantity import Quantity_Color
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import XCAFDoc_ColorGen, XCAFDoc_ColorSurf, XCAFDoc_DocumentTool, XCAFDoc_ShapeTool

ap = argparse.ArgumentParser()
ap.add_argument("step")
ap.add_argument("glb")
ap.add_argument("--tol", type=float, default=0.3)
ap.add_argument("--angle", type=float, default=0.5)
ap.add_argument("--up", choices=["y", "z", "-z"], default="z")
args = ap.parse_args()
GREY = (0.6, 0.62, 0.65)

doc = TDocStd_Document(TCollection_ExtendedString("doc"))
reader = STEPCAFControl_Reader()
reader.SetColorMode(True)
reader.SetNameMode(True)
if reader.ReadFile(args.step) != IFSelect_RetDone or not reader.Transfer(doc):
    raise SystemExit("could not read the STEP file")
shapes = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
colors = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())


def label_name(label):
    attr = TDataStd_Name()
    return attr.Get().ToExtString().strip() if label.FindAttribute(TDataStd_Name.GetID_s(), attr) else ""


def referred(label):
    target = TDF_Label()
    return target if XCAFDoc_ShapeTool.GetReferredShape_s(label, target) else label


def children(label):
    seq = TDF_LabelSequence()
    XCAFDoc_ShapeTool.GetComponents_s(label, seq)
    return [seq.Value(i) for i in range(1, seq.Length() + 1)]


def color_of(target):
    """Color of a label or shape, or None. RGB is linear, which is what glTF wants."""
    c = Quantity_Color()
    for kind in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen):
        found = colors.GetColor_s(target, kind, c) if isinstance(target, TDF_Label) else colors.GetColor(target, kind, c)
        if found:
            return (round(c.Red(), 3), round(c.Green(), 3), round(c.Blue(), 3))
    return None


def add_shape(label, loc, inherited, out):
    """Collect triangles per color for a label and everything under it."""
    target = referred(label)
    color = color_of(label) or color_of(target) or inherited
    kids = children(target)
    if kids:
        for k in kids:
            add_shape(k, loc.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(k)), color, out)
        return
    shape = XCAFDoc_ShapeTool.GetShape_s(target)
    BRepMesh_IncrementalMesh(shape, args.tol, False, args.angle, True)
    faces = TopExp_Explorer(shape, TopAbs_FACE)
    while faces.More():
        face = TopoDS.Face_s(faces.Current()) if hasattr(TopoDS, "Face_s") else TopoDS.Face(faces.Current())
        faces.Next()
        at = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, at)
        if tri is None:
            continue
        move = loc.Multiplied(at).Transformation()
        pts = []
        for i in range(1, tri.NbNodes() + 1):
            p = tri.Node(i).Transformed(move)
            pts.append((p.X(), p.Y(), p.Z()))
        idx = [tri.Triangle(i).Get() for i in range(1, tri.NbTriangles() + 1)]
        pts, idx = np.array(pts) / 1000, np.array(idx) - 1
        if face.Orientation() == TopAbs_REVERSED:
            idx = idx[:, ::-1]
        # Smooth inside a CAD face, sharp between faces.
        cross = np.cross(pts[idx[:, 1]] - pts[idx[:, 0]], pts[idx[:, 2]] - pts[idx[:, 0]])
        normal = np.zeros_like(pts)
        for k in range(3):
            np.add.at(normal, idx[:, k], cross)
        length = np.linalg.norm(normal, axis=1, keepdims=True)
        normal = np.where(length > 0, normal / np.maximum(length, 1e-30), [0, 0, 1])
        out[color_of(face) or color].append((pts, normal, idx))


free = TDF_LabelSequence()
shapes.GetFreeShapes(free)
top = free.Value(1)
loc = TopLoc_Location()
while len(children(referred(top))) == 1:
    top = children(referred(top))[0]
    loc = loc.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(top))

parts, seen = [], Counter()
for label in children(referred(top)):
    groups = defaultdict(list)
    add_shape(label, loc.Multiplied(XCAFDoc_ShapeTool.GetLocation_s(label)), GREY, groups)
    if not groups:
        continue
    name = label_name(referred(label)) or "part"
    seen[name] += 1
    parts.append((f"{name}-{seen[name]}", groups))
if not parts:
    raise SystemExit("no parts found")

every = np.concatenate([p for _, g in parts for chunks in g.values() for p, _, _ in chunks])
center = (every.min(0) + every.max(0)) / 2
turn = {"y": lambda a: a, "z": lambda a: np.stack([a[:, 0], a[:, 2], -a[:, 1]], 1), "-z": lambda a: np.stack([a[:, 0], -a[:, 2], a[:, 1]], 1)}[args.up]

blob, views, accessors, materials, meshes, nodes, mats = bytearray(), [], [], [], [], [], {}


def push(array, kind, bounds=False):
    views.append({"buffer": 0, "byteOffset": len(blob), "byteLength": array.nbytes})
    blob.extend(array.tobytes())
    entry = {"bufferView": len(views) - 1, "componentType": 5125 if array.dtype == np.uint32 else 5126, "count": len(array), "type": kind}
    if bounds:
        entry |= {"min": array.min(0).tolist(), "max": array.max(0).tolist()}
    accessors.append(entry)
    return len(accessors) - 1


for name, groups in parts:
    prims = []
    for rgb, chunks in groups.items():
        if rgb not in mats:
            mats[rgb] = len(materials)
            materials.append({"name": f"c{len(materials)}", "pbrMetallicRoughness": {"baseColorFactor": [*rgb, 1], "metallicFactor": 0, "roughnessFactor": 0.55}})
        offsets = np.cumsum([0] + [len(p) for p, _, _ in chunks])
        pos = turn(np.concatenate([p for p, _, _ in chunks]) - center).astype("<f4")
        nor = turn(np.concatenate([n for _, n, _ in chunks])).astype("<f4")
        ind = np.concatenate([i + o for (_, _, i), o in zip(chunks, offsets)]).astype("<u4").ravel()
        prims.append({"attributes": {"POSITION": push(pos, "VEC3", True), "NORMAL": push(nor, "VEC3")}, "indices": push(ind, "SCALAR"), "material": mats[rgb]})
    print(f"{name}: {sum(accessors[p['indices']]['count'] for p in prims) // 3} triangles")
    meshes.append({"primitives": prims})
    nodes.append({"name": name, "mesh": len(meshes) - 1})
nodes.append({"name": "assembly", "children": list(range(len(nodes)))})

gltf = {
    "asset": {"version": "2.0", "generator": "step-to-glb.py"}, "scene": 0, "scenes": [{"nodes": [len(nodes) - 1]}],
    "nodes": nodes, "meshes": meshes, "materials": materials, "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(blob)}],
}
head = json.dumps(gltf).encode()
head += b" " * (-len(head) % 4)
with open(args.glb, "wb") as f:
    f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(head) + len(blob)))
    f.write(struct.pack("<I4s", len(head), b"JSON") + head)
    f.write(struct.pack("<I4s", len(blob), b"BIN\0") + blob)
print(f"{args.glb}: {len(parts)} parts, {(28 + len(head) + len(blob)) / 1e6:.1f} MB")
