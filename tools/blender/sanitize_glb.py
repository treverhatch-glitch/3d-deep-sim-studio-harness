#!/usr/bin/env python3
"""
tools/blender/sanitize_glb.py - the asset normaliser (harness/asset-factory.mjs runs it under the heavy lock).

  blender -b --factory-startup -P tools/blender/sanitize_glb.py -- --in <mesh> --spec <name>.asset-spec.json \\
    --out <dir>/<name>.glb [--fit] [--preview-size 512]
  python tools/blender/sanitize_glb.py -- ...   (the same, with the `bpy` module installed)

Reads .glb/.gltf/.fbx/.obj. Fixes units (a standard unit factor that brings every side inside the spec), axes (a
Z-up or turned mesh, judged from the spec's three sides), applied transforms and the pivot (bottom centre, y = 0).
It never stretches: --fit scales uniformly to the spec's largest side. Merges duplicate materials, makes UCX_<id>
(convex hull) first, then LOD0 to lod0MaxTris minus the hull, LOD1/LOD2 from LOD0, keeps socket empties, renders
<name>.preview-front/-34/-top.png and exports glTF Y-up. Writes <name>.sanitize.json (before, after, failures).
Kill switches (exit 3): non-finite vertices, a side outside tolerancePct, a missing socket.
"""

import json
import math
import os
import sys

UNIT_FACTORS = [0.001, 0.01, 0.0254, 0.1, 0.3048, 10.0, 100.0, 1000.0]


def parse_args():
    import argparse
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser(description="Normalise a mesh to its asset spec")
    p.add_argument("--in", dest="src", required=True)
    p.add_argument("--spec", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--fit", action="store_true")
    p.add_argument("--preview-size", type=int, default=512)
    p.add_argument("--no-previews", action="store_true")
    return p.parse_args(argv)


def spec_sides(spec):
    """(width, height, length) in metres, None for a side not given, and the tolerance as a fraction."""
    d = spec.get("dimsMeters") or {}
    side = lambda k: float(d[k]) if isinstance(d.get(k), (int, float)) and d[k] > 0 else None
    return (side("width"), side("height"), side("length")), float(d.get("tolerancePct", 5)) / 100.0


def gl(v):
    """Blender (Z-up) -> glTF (Y-up): x, z, -y."""
    return [round(v[0], 5), round(v[2], 5), round(-v[1], 5)]


def import_mesh(path):
    import bpy
    ext = os.path.splitext(path)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    else:
        raise SystemExit(f"sanitize: can't read {ext} files (.glb, .gltf, .fbx, .obj)")


def world_verts(objs):
    out = []
    for o in objs:
        mw = o.matrix_world
        used = {i for p in o.data.polygons for i in p.vertices}
        out.extend(mw @ v.co for v in o.data.vertices if v.index in used)
    return out


def bounds(verts):
    fin = [v for v in verts if all(math.isfinite(c) for c in v)]
    if not fin:
        return None
    lo = [min(v[i] for v in fin) for i in range(3)]
    hi = [max(v[i] for v in fin) for i in range(3)]
    return lo, hi


def tris_of(objs):
    n = 0
    for o in objs:
        o.data.calc_loop_triangles()
        n += len(o.data.loop_triangles)
    return n


def measure(objs):
    """Bounds, triangles, pivot and materials in glTF terms (x = width, y = height, z = length)."""
    verts = world_verts(objs)
    nonfinite = sum(1 for v in verts if not all(math.isfinite(c) for c in v))
    b = bounds(verts)
    mats = sorted({s.material.name for o in objs for s in o.material_slots if s.material})
    if not b:
        return {"nonFinite": nonfinite, "triangles": tris_of(objs), "materials": mats}
    lo, hi = b
    size = [hi[i] - lo[i] for i in range(3)]
    bottom_centre = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]
    return {
        "bounds": {"min": gl([lo[0], hi[1], lo[2]]), "max": gl([hi[0], lo[1], hi[2]]),
                   "size": [round(size[0], 5), round(size[2], 5), round(size[1], 5)]},
        "triangles": tris_of(objs), "nonFinite": nonfinite,
        "pivot": gl(bottom_centre), "materials": mats,
    }


def join_meshes():
    """Every mesh joined into one object with its transforms applied; returns it and the socket empties."""
    import bpy
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    empties = [o for o in bpy.data.objects if o.type == "EMPTY"]
    if not meshes:
        raise SystemExit("sanitize: the file holds no mesh")
    for o in list(meshes) + list(empties):
        mw = o.matrix_world.copy()
        o.parent = None
        o.matrix_world = mw
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return obj, empties


def transform_all(obj, empties, matrix):
    obj.data.transform(matrix)
    obj.data.update()
    for e in empties:
        e.matrix_world = matrix @ e.matrix_world


def dims(obj):
    lo, hi = bounds(world_verts([obj]))
    return [hi[i] - lo[i] for i in range(3)]


def fix_axes(obj, empties, want, notes):
    """Turn the mesh so its sides match the spec's (only with all three sides given): Z-up and turned meshes."""
    from mathutils import Matrix
    if None in want:
        return
    w, h, l = want
    target = [w, l, h]
    cands = [("as is", Matrix.Identity(4)), ("Z-up: turned -90 deg about X", Matrix.Rotation(-math.pi / 2, 4, "X")),
             ("turned 90 deg about the up axis", Matrix.Rotation(math.pi / 2, 4, "Z")),
             ("Z-up and turned", Matrix.Rotation(math.pi / 2, 4, "Z") @ Matrix.Rotation(-math.pi / 2, 4, "X"))]
    d = dims(obj)

    def score(m):
        r = m.to_3x3()
        nd = [abs(r[i][0]) * d[0] + abs(r[i][1]) * d[1] + abs(r[i][2]) * d[2] for i in range(3)]
        ratios = [math.log(max(nd[i], 1e-9) / target[i]) for i in range(3)]
        mean = sum(ratios) / 3
        return sum(abs(x - mean) for x in ratios)

    best = min(cands, key=lambda c: score(c[1]))
    if best[0] != "as is" and score(best[1]) + 0.05 < score(cands[0][1]):
        transform_all(obj, empties, best[1])
        notes.append(f"axes: {best[0]}")


def fix_scale(obj, empties, want, tol, fit, notes):
    """Uniform only. A unit factor that puts every given side inside the tolerance, or --fit to the largest side."""
    from mathutils import Matrix
    d = dims(obj)
    got = [d[0], d[2], d[1]]
    given = [(i, want[i]) for i in range(3) if want[i]]
    inside = lambda k: all(abs(got[i] * k - v) <= v * tol + 1e-6 for i, v in given)
    factor = 1.0
    if given and not inside(1.0):
        err = lambda k: max(abs(math.log(max(got[i] * k, 1e-9) / v)) for i, v in given)
        unit = next((k for k in UNIT_FACTORS if inside(k)), None) or min(UNIT_FACTORS + [1.0], key=err)
        if fit:
            i, v = max(given, key=lambda x: x[1])
            factor = v / max(got[i], 1e-9)
            notes.append(f"--fit: scaled by {round(factor, 5)} to the largest side")
        elif unit != 1.0 and err(unit) < err(1.0):
            factor = unit
            notes.append(f"units: scaled by {unit}" + ("" if inside(unit) else " (the nearest unit; a side is still outside)"))
    if factor != 1.0:
        transform_all(obj, empties, Matrix.Scale(factor, 4))
    return factor


def pivot_bottom_centre(obj, empties):
    from mathutils import Matrix, Vector
    lo, hi = bounds(world_verts([obj]))
    c = Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]))
    transform_all(obj, empties, Matrix.Translation(-c))


def merge_materials(obj, notes):
    """Slots whose materials look the same (base name before .001, base colour, roughness, metallic) become one."""
    import bpy
    sig = {}
    remap = {}
    for i, s in enumerate(obj.material_slots):
        m = s.material
        if not m:
            continue
        bsdf = m.node_tree.nodes.get("Principled BSDF") if m.node_tree else None
        val = lambda k: tuple(round(x, 3) for x in bsdf.inputs[k].default_value) if bsdf and hasattr(bsdf.inputs[k].default_value, "__len__") else (round(bsdf.inputs[k].default_value, 3) if bsdf else None)
        key = (m.name.split(".")[0], val("Base Color"), val("Roughness"), val("Metallic"))
        if key in sig:
            remap[i] = sig[key]
        else:
            sig[key] = i
    if not remap:
        return
    for p in obj.data.polygons:
        if p.material_index in remap:
            p.material_index = remap[p.material_index]
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.material_slot_remove_unused()
    notes.append(f"materials: merged {len(remap)} duplicate(s)")


def copy_of(obj, name):
    import bpy
    c = obj.copy()
    c.data = obj.data.copy()
    c.name = name
    c.data.name = name
    bpy.context.collection.objects.link(c)
    return c


def weld(obj, notes):
    """Join the split copies of each vertex (importers split at UV and normal seams); decimation tears a split mesh."""
    import bmesh
    span = max(dims(obj)) or 1.0
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    n = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=span * 1e-5)
    if len(bm.verts) < n:
        notes.append(f"welded {n - len(bm.verts)} split vertices")
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def decimate_to(obj, target):
    """Collapse-decimate until the triangles are at or under target (a few passes: the ratio is not exact)."""
    import bpy
    for _ in range(6):
        n = tris_of([obj])
        if n <= target or n <= 4:
            return n
        mod = obj.modifiers.new("decimate", "DECIMATE")
        mod.ratio = max(0.001, target / n * 0.97)
        mod.use_collapse_triangulate = True
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    return tris_of([obj])


def convex_hull(obj, name, cap=256):
    """The hull of the extreme points along cap/2 even directions: convex, at most about cap triangles."""
    import bmesh
    c = copy_of(obj, name)
    c.data.materials.clear()
    vs = [v.co.copy() for v in c.data.vertices]
    n = max(8, cap // 2)
    dirs = []
    for i in range(n):
        y = 1 - 2 * (i + 0.5) / n
        r, t = math.sqrt(max(0.0, 1 - y * y)), math.pi * (3 - math.sqrt(5)) * i
        dirs.append((r * math.cos(t), y, r * math.sin(t)))
    pts = {max(range(len(vs)), key=lambda k: vs[k].dot(d)) for d in dirs}
    bm = bmesh.new()
    for k in sorted(pts):
        bm.verts.new(vs[k])
    res = bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.delete(bm, geom=res["geom_interior"] + res["geom_unused"], context="VERTS")
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(c.data)
    bm.free()
    return c


def render_previews(obj, stem, size, hide):
    """Front, 3/4 and top: orthographic, framed on the bounds with a margin, plain dark world, even light."""
    import bpy
    from mathutils import Vector
    sc = bpy.context.scene
    for o in hide:
        o.hide_render = True
    lo, hi = bounds(world_verts([obj]))
    centre = Vector([(lo[i] + hi[i]) / 2 for i in range(3)])
    span = max(hi[i] - lo[i] for i in range(3)) or 1.0
    world = bpy.data.worlds.new("plain") if not sc.world else sc.world
    sc.world = world
    world.color = (0.05, 0.05, 0.06)
    sc.render.resolution_x = sc.render.resolution_y = size
    sc.render.film_transparent = False
    sc.render.image_settings.file_format = "PNG"
    sc.render.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "STUDIO"
    sc.display.shading.color_type = "MATERIAL"
    cam_data = bpy.data.cameras.new("preview")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = span * 1.6
    cam = bpy.data.objects.new("preview", cam_data)
    sc.collection.objects.link(cam)
    sc.camera = cam
    views = {"front": Vector((0, -1, 0)), "34": Vector((1, -1, 0.8)), "top": Vector((0, 0, 1))}
    files = []
    for name, d in views.items():
        cam.location = centre + d.normalized() * span * 4
        up = "Y" if name == "top" else "Z"
        cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", up).to_euler()
        sc.render.filepath = f"{stem}.preview-{name}.png"
        bpy.ops.render.render(write_still=True)
        files.append(os.path.basename(sc.render.filepath))
    bpy.data.objects.remove(cam)
    for o in hide:
        o.hide_render = False
    return files


def kill_switches(after, want, tol, spec, empties):
    fails = []
    if after.get("nonFinite"):
        fails.append(f"non-finite: {after['nonFinite']} vertex position(s) are NaN or infinite")
    size = (after.get("bounds") or {}).get("size")
    names = ("width", "height", "length")
    for i, v in enumerate(want):
        if v and size and abs(size[(0, 1, 2)[i]] - v) > v * tol + 1e-6:
            fails.append(f"dims: {names[i]} {round(size[i], 3)} m, spec {v} m +/- {round(tol * 100, 2)} %")
    have = {e.name for e in empties}
    missing = [s for s in (spec.get("sockets") or {}) if s not in have]
    if missing:
        fails.append(f"sockets: missing {', '.join(missing)}")
    return fails


def main():
    import bpy
    a = parse_args()
    with open(a.spec, encoding="utf-8") as f:
        spec = json.load(f)
    name = str(spec.get("id") or os.path.splitext(os.path.basename(a.out))[0])
    want, tol = spec_sides(spec)
    budgets = spec.get("budgets") or {}
    bpy.ops.wm.read_factory_settings(use_empty=True)
    import_mesh(os.path.abspath(a.src))
    before = measure([o for o in bpy.data.objects if o.type == "MESH"])
    notes = []
    report = {"name": name, "input": a.src, "blender": bpy.app.version_string, "before": before, "notes": notes}
    if before.get("nonFinite"):
        report["failures"] = [f"non-finite: {before['nonFinite']} vertex position(s) are NaN or infinite"]
        return finish(a, report, 3)
    obj, empties = join_meshes()
    obj.name = obj.data.name = name
    fix_axes(obj, empties, want, notes)
    report["scaleFactor"] = fix_scale(obj, empties, want, tol, a.fit, notes)
    pivot_bottom_centre(obj, empties)
    merge_materials(obj, notes)
    weld(obj, notes)
    col = convex_hull(obj, f"UCX_{name}") if spec.get("collider", "convex_hull_UCX") == "convex_hull_UCX" else None
    col_tris = tris_of([col]) if col else 0
    lod0 = budgets.get("lod0MaxTris")
    lods = {"lod0": decimate_to(obj, max(4, int(lod0) - col_tris)) if lod0 else tris_of([obj])}
    prev = obj
    for k in (1, 2):
        b = budgets.get(f"lod{k}MaxTris")
        if not b:
            continue
        c = copy_of(prev, f"{name}_LOD{k}")
        lods[f"lod{k}"] = decimate_to(c, int(b))
        prev = c
    lod_objs = [o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith(f"{name}_LOD")]
    stem = os.path.splitext(os.path.abspath(a.out))[0]
    os.makedirs(os.path.dirname(stem), exist_ok=True)
    report["after"] = measure([obj])
    report["lods"] = lods
    report["collider"] = {"name": col.name, "triangles": col_tris} if col else None
    report["sockets"] = {e.name: gl(e.matrix_world.translation) for e in empties}
    report["previews"] = [] if a.no_previews else render_previews(obj, stem, a.preview_size, lod_objs + ([col] if col else []))
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(a.out), export_format="GLB", export_yup=True, use_selection=False)
    report["failures"] = kill_switches(report["after"], want, tol, spec, empties)
    return finish(a, report, 3 if report["failures"] else 0)


def finish(a, report, code):
    stem = os.path.splitext(os.path.abspath(a.out))[0]
    os.makedirs(os.path.dirname(stem), exist_ok=True)
    with open(f"{stem}.sanitize.json", "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2)
    for line in report.get("failures") or []:
        print(f"sanitize: kill switch: {line}", file=sys.stderr)
    print(f"sanitize: wrote {stem}.sanitize.json")
    sys.stdout.flush()
    os._exit(code)


if __name__ == "__main__":
    main()
