# -*- coding: utf-8 -*-
"""Export walk-through assets from chizhou-no11-film.blend:
  assets/campus.glb     decimated exterior (procedural materials -> flat albedo, image materials kept)
  assets/classroom.glb  interior classroom
  assets/ground.glb     walkable ground collider mesh (exterior)
  assets/boxes.json     OBB obstacle list (exterior, three.js coords)
  assets/trees.json     billboard tree instances
"""
import bpy, sys, os, math, json, random, time
import numpy as np
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from miniglb import GLB

ONLY = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ASSETS = "D:/AI/Qoder/2026-12-24/18dd9076/校园游览/assets"
os.makedirs(ASSETS, exist_ok=True)
T0 = time.time()

PROTO_DATA = {
    "BezierCurve.003": "tree_a",
    "Tree Small 02 · detached twig and leaf crown": "tree_b",
    "秋林共享原型 · 0": "autumn_0",
    "秋林共享原型 · 1": "autumn_1",
    "秋林共享原型 · 2": "autumn_2",
    "秋林共享原型 · 3": "autumn_3",
}
GROUND_COLLS = {
    "校园 01 · 场地、步道及校史庭院", "04 · 秋浦中路与铺地", "校园 04 · 田径场与球场",
    "校园 04D · 用户全景对照：旗台与大门侧弯道", "校园 04C · 楼侧三块球场与隔离带",
    "校园 04C · 教学楼侧人行通道与围网", "修订 01B · 北院通行与日晷", "修订 02 · 北院弧形水院",
    "修订 03 · 南院柱式喷泉", "03 · 通道与伸缩门",
}

# ============================ material flattening ============================
def _col(v):
    if isinstance(v, (tuple, list)):
        if len(v) >= 3:
            return (float(v[0]), float(v[1]), float(v[2]))
        return (float(v[0]),) * 3
    return (float(v),) * 3

def _num(v):
    if isinstance(v, (tuple, list)):
        return sum(float(x) for x in v) / len(v)
    return float(v)

def _mixc(a, b, f):
    f = max(0.0, min(1.0, f))
    return (a[0] * (1 - f) + b[0] * f, a[1] * (1 - f) + b[1] * f, a[2] * (1 - f) + b[2] * f)

def _ramp(ramp, f):
    els = ramp.elements
    if not len(els):
        return (0.5, 0.5, 0.5)
    pts = sorted([(e.position, e.color[:3]) for e in els], key=lambda p: p[0])
    if f <= pts[0][0]:
        return tuple(pts[0][1])
    if f >= pts[-1][0]:
        return tuple(pts[-1][1])
    for i in range(len(pts) - 1):
        p0, c0 = pts[i]; p1, c1 = pts[i + 1]
        if p0 <= f <= p1:
            if ramp.interpolation == 'CONSTANT':
                return tuple(c0)
            t = (f - p0) / max(1e-9, p1 - p0)
            return tuple(c0[k] * (1 - t) + c1[k] * t for k in range(3))
    return tuple(pts[-1][1])

def ev(sock, env):
    if sock.is_linked:
        l = sock.links[0]
        return ev_out(l.from_node, l.from_socket.name, env)
    dv = sock.default_value
    try:
        return tuple(dv)
    except TypeError:
        return float(dv)

def ev_out(node, out, env):
    t = node.type
    rng = env["rng"]
    if t == 'RGB':
        return tuple(node.outputs[0].default_value)[:3]
    if t == 'VALUE':
        return float(node.outputs[0].default_value)
    if t == 'REROUTE':
        return ev(node.inputs[0], env)
    if t == 'MIX_RGB':
        f = _num(ev(node.inputs[0], env))
        a = _col(ev(node.inputs[1], env)); b = _col(ev(node.inputs[2], env))
        bt = node.blend_type
        if bt == 'MULTIPLY':
            return _mixc(a, (a[0] * b[0], a[1] * b[1], a[2] * b[2]), f)
        if bt == 'ADD':
            return _mixc(a, (a[0] + b[0], a[1] + b[1], a[2] + b[2]), f)
        if bt == 'SCREEN':
            return _mixc(a, (1 - (1 - a[0]) * (1 - b[0]), 1 - (1 - a[1]) * (1 - b[1]), 1 - (1 - a[2]) * (1 - b[2])), f)
        if bt == 'SUBTRACT':
            return _mixc(a, (a[0] - b[0], a[1] - b[1], a[2] - b[2]), f)
        if bt == 'DARKEN':
            return _mixc(a, tuple(min(a[k], b[k]) for k in range(3)), f)
        if bt == 'LIGHTEN':
            return _mixc(a, tuple(max(a[k], b[k]) for k in range(3)), f)
        if bt == 'OVERLAY':
            def ov(x, y):
                return 2 * x * y if x < 0.5 else 1 - 2 * (1 - x) * (1 - y)
            return _mixc(a, tuple(ov(a[k], b[k]) for k in range(3)), f)
        return _mixc(a, b, f)
    if t == 'VALTORGB':
        return _ramp(node.color_ramp, _num(ev(node.inputs[0], env)))
    if t == 'TEX_NOISE':
        v = rng.random()
        return (v, v, v) if out == 'Color' else v
    if t == 'NEW_GEOMETRY':
        if out in ('Position', 'Normal', 'Tangent', 'True Normal', 'Incoming', 'Parametric'):
            return (rng.random(), rng.random(), rng.random())
        return rng.random()
    if t == 'OBJECT_INFO':
        if out == 'Random':
            return rng.random()
        if out == 'Color':
            v = rng.random(); return (v, v, v)
        return 0.5
    if t == 'TEX_COORD':
        return (rng.random(), rng.random(), rng.random())
    if t == 'ATTRIBUTE':
        v = rng.random()
        return (v, v, v)
    if t == 'TEX_BRICK':
        c1 = _col(ev(node.inputs['Color1'], env)) if 'Color1' in node.inputs else (0.5, 0.5, 0.5)
        c2 = _col(ev(node.inputs['Color2'], env)) if 'Color2' in node.inputs else c1
        c3 = _col(ev(node.inputs['Mortar'], env)) if 'Mortar' in node.inputs else c1
        return tuple((c1[k] + c2[k]) * 0.4 + c3[k] * 0.2 for k in range(3))
    if t == 'MATH':
        a = _num(ev(node.inputs[0], env)); b = _num(ev(node.inputs[1], env))
        op = node.operation
        try:
            if op == 'ADD': return a + b
            if op == 'SUBTRACT': return a - b
            if op == 'MULTIPLY': return a * b
            if op == 'DIVIDE': return a / b if abs(b) > 1e-9 else 0.0
            if op == 'POWER': return a ** b
            if op == 'MINIMUM': return min(a, b)
            if op == 'MAXIMUM': return max(a, b)
            if op == 'ABSOLUTE': return abs(a)
            if op == 'SQRT': return math.sqrt(max(0.0, a))
            if op == 'FLOOR': return math.floor(a)
            if op == 'CEIL': return math.ceil(a)
            if op == 'FRACT': return a - math.floor(a)
            if op == 'MODULO': return a % b if abs(b) > 1e-9 else 0.0
            if op == 'SIGN': return (a > 0) - (a < 0)
            if op == 'SINE': return math.sin(a)
            if op == 'COSINE': return math.cos(a)
        except Exception:
            return 0.5
        return a
    if t == 'MAP_RANGE':
        x = _num(ev(node.inputs[0], env))
        fmin = _num(ev(node.inputs[1], env)); fmax = _num(ev(node.inputs[2], env))
        tmin = _num(ev(node.inputs[3], env)); tmax = _num(ev(node.inputs[4], env))
        if abs(fmax - fmin) < 1e-9:
            return tmin
        u = (x - fmin) / (fmax - fmin)
        if getattr(node, 'clamp', True):
            u = max(0.0, min(1.0, u))
        return tmin + (tmax - tmin) * u
    if t in ('SEPRGB', 'SEPARATE_COLOR', 'SEPXYZ'):
        v = ev(node.inputs[0], env)
        idx = {'Red': 0, 'Green': 1, 'Blue': 2, 'X': 0, 'Y': 1, 'Z': 2}.get(out, 0)
        if isinstance(v, (tuple, list)):
            if len(v) >= 3:
                return float(v[idx])
            return float(v[0])
        return float(v)
    if t in ('COMBXYZ', 'COMBRGB', 'COMBINE_COLOR'):
        vals = []
        for i in node.inputs[:3]:
            vals.append(_num(ev(i, env)))
        return tuple(vals)
    if t == 'VECT_MATH':
        a = _col(ev(node.inputs[0], env)); b = _col(ev(node.inputs[1], env)) if len(node.inputs) > 1 else (0, 0, 0)
        op = node.operation
        if op == 'ADD': return tuple(a[k] + b[k] for k in range(3))
        if op == 'SUBTRACT': return tuple(a[k] - b[k] for k in range(3))
        if op == 'MULTIPLY': return tuple(a[k] * b[k] for k in range(3))
        if op == 'DIVIDE': return tuple(a[k] / b[k] if abs(b[k]) > 1e-9 else 0 for k in range(3))
        if op == 'LENGTH': return math.sqrt(sum(x * x for x in a))
        if op == 'DISTANCE': return math.sqrt(sum((a[k] - b[k]) ** 2 for k in range(3)))
        if op == 'NORMALIZE':
            l = math.sqrt(sum(x * x for x in a)) or 1.0
            return tuple(x / l for x in a)
        if op == 'SCALE':
            if len(node.inputs) > 3:
                return tuple(x * _num(ev(node.inputs[3], env)) for x in a)
        return a
    if t == 'RGBTOBW':
        c = _col(ev(node.inputs[0], env)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    if t == 'INVERT':
        c = _col(ev(node.inputs[0], env)); f = _num(ev(node.inputs[1], env)) if len(node.inputs) > 1 else 1.0
        return tuple(1 - (1 - x) * f for x in c)
    if t in ('HUE_SAT', 'BRIGHTCONTRAST', 'GAMMA', 'CURVE_RGB'):
        return _col(ev(node.inputs[0], env))
    if t in ('TEX_WAVE', 'TEX_VORONOI', 'TEX_GRADIENT', 'TEX_CHECKER', 'TEX_MAGIC', 'TEX_GABOR'):
        v = rng.random()
        return (v, v, v) if out == 'Color' else v
    if t == 'GROUP':
        v = rng.random()
        return (v, v, v) if out in ('Color', 'Vector', 'Offset', 'Scale') else v
    if t == 'TEX_IMAGE':
        return (0.5, 0.5, 0.5)
    if t == 'BUMP':
        return 0.5
    return 0.5 if out not in ('Color', 'Vector') else (0.5, 0.5, 0.5)

def _find_tex_image(node, depth=0, seen=None):
    """Find TEX_IMAGE feeding a base-color chain (skip normal/bump-only branches)."""
    if seen is None:
        seen = set()
    if node in seen or depth > 10:
        return None
    seen.add(node)
    if node.type == 'TEX_IMAGE' and node.image is not None:
        return node.image
    for i in node.inputs:
        if i.is_linked and i.type in ('RGBA', 'VALUE', 'VECTOR'):
            if i.name.lower() in ('normal', 'strength', 'height', 'distance', 'scale'):
                continue
            r = _find_tex_image(i.links[0].from_node, depth + 1, seen)
            if r is not None:
                return r
    return None

_MAT_CACHE = {}

def flatten_material(mat):
    """returns (color(float3 linear), image_name or None)"""
    if mat is None:
        return ((0.72, 0.72, 0.72), None)
    if mat.name in _MAT_CACHE:
        return _MAT_CACHE[mat.name]
    res = ((0.72, 0.72, 0.72), None)
    try:
        if mat.use_nodes and mat.node_tree:
            b = next((n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            if b is not None:
                sock = b.inputs.get('Base Color')
                if sock is not None:
                    if sock.is_linked:
                        img = _find_tex_image(sock.links[0].from_node)
                        if img is not None:
                            bts = img_bytes(img)
                            if bts:
                                res = ((1.0, 1.0, 1.0), img.name)
                            else:
                                res = ((0.7, 0.7, 0.7), None)
                        else:
                            acc = [0.0, 0.0, 0.0]; n = 24
                            for s in range(n):
                                c = _col(ev(sock, {"rng": random.Random((hash(mat.name) ^ (s * 7919)) & 0xffffffff)}))
                                acc[0] += max(0.0, min(1.0, c[0])); acc[1] += max(0.0, min(1.0, c[1])); acc[2] += max(0.0, min(1.0, c[2]))
                            res = ((acc[0] / n, acc[1] / n, acc[2] / n), None)
                    else:
                        c = sock.default_value
                        res = ((float(c[0]), float(c[1]), float(c[2])), None)
    except Exception as ex:
        print("MAT_FAIL", mat.name, ex, flush=True)
    _MAT_CACHE[mat.name] = res
    return res

def img_bytes(img):
    try:
        if img.packed_file is not None:
            return bytes(img.packed_file.data)
    except Exception:
        pass
    p = bpy.path.abspath(img.filepath)
    if os.path.exists(p):
        with open(p, 'rb') as fh:
            return fh.read()
    return None

# ============================ geometry helpers ============================
def base_tris(me):
    n = len(me.polygons)
    if n == 0:
        return 0
    lt = np.empty(n, np.int32)
    me.polygons.foreach_get('loop_total', lt)
    return int((lt.astype(np.int64) - 2).sum())

def get_eval_mesh(o, dec=None, ratio=None, dissolve_angle=None):
    if dec:
        if o.data.users > 1:
            o.data = o.data.copy()
        m = o.modifiers.new("gdec", 'DECIMATE')
        if dec == 'collapse':
            m.decimate_type = 'COLLAPSE'
            m.ratio = max(1e-4, min(1.0, ratio))
        elif dec == 'dissolve':
            m.decimate_type = 'DISSOLVE'
            m.angle_limit = math.radians(dissolve_angle or 3.0)
    dg = bpy.context.evaluated_depsgraph_get()
    dg.update()
    oe = o.evaluated_get(dg)
    me = oe.to_mesh()
    return oe, me

def extract_arrays(me, M):
    nv = len(me.vertices)
    co = np.empty(nv * 3, np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    R = np.array(M.to_3x3(), dtype=np.float32)
    T = np.array(M.translation, dtype=np.float32)
    pos = co @ R.T + T
    me.calc_loop_triangles()
    nt = len(me.loop_triangles)
    tv = np.empty(nt * 3, np.int32); me.loop_triangles.foreach_get('vertices', tv); tv = tv.reshape(-1, 3)
    tl = np.empty(nt * 3, np.int32); me.loop_triangles.foreach_get('loops', tl); tl = tl.reshape(-1, 3)
    tm = np.empty(nt, np.int32); me.loop_triangles.foreach_get('material_index', tm)
    nl = len(me.loops)
    nrm = None
    try:
        cn = np.empty(nl * 3, np.float32)
        me.corner_normals.foreach_get('vector', cn)
        nrm = cn.reshape(-1, 3)
        try:
            Rn = np.linalg.inv(R).T.astype(np.float32)
            nrm = nrm @ Rn.T
        except Exception:
            pass
        ln = np.linalg.norm(nrm, axis=1, keepdims=True)
        ln[ln == 0] = 1.0
        nrm = nrm / ln
    except Exception as ex:
        print("corner_normals fail:", ex, flush=True)
    uv = None
    if len(me.uv_layers) > 0:
        try:
            uva = np.empty(nl * 2, np.float32)
            me.uv_layers.active.data.foreach_get('uv', uva)
            uv = uva.reshape(-1, 2).copy()
            uv[:, 1] = 1.0 - uv[:, 1]
        except Exception:
            uv = None
    return pos, nrm, uv, tv, tl, tm

def to_three(v):
    return np.stack([v[:, 0], v[:, 2], -v[:, 1]], axis=1).astype(np.float32)

def export_scene_render(scene_name, out_name, exclude_fn, decider):
    sc = bpy.data.scenes[scene_name]
    bpy.context.window.scene = sc
    bpy.context.view_layer.update()
    groups = {}
    n_obj = 0; n_dec = 0
    for o in list(sc.objects):
        if o.type != 'MESH' or o.hide_render:
            continue
        if exclude_fn(o):
            continue
        me0 = o.data
        t0 = base_tris(me0)
        target = decider(o, t0)
        if target is not None and target < t0 * 0.97:
            oe, me = get_eval_mesh(o, 'collapse', target / t0)
            n_dec += 1
        else:
            oe, me = get_eval_mesh(o)
        try:
            if len(me.polygons) == 0:
                continue
            pos, nrm, uv, tv, tl, tm = extract_arrays(me, o.matrix_world)
            mats = list(me.materials)
            if not mats:
                mats = [None]
            for s in range(len(mats)):
                sel = tm == s
                if not sel.any():
                    continue
                mat = mats[s] if s < len(mats) else None
                mname = mat.name if mat is not None else "__default"
                is_city = any('街区外部环境' in c.name for c in o.users_collection)
                gkey = ("CITY|" + mname) if is_city else mname
                fcol, imgname = flatten_material(mat)
                keys = tv[sel].reshape(-1)
                lidx = tl[sel].reshape(-1)
                p = pos[keys]
                nn = nrm[lidx] if nrm is not None else np.zeros((len(lidx), 3), np.float32)
                if imgname is not None:
                    u = uv[lidx] if uv is not None else np.zeros((len(lidx), 2), np.float32)
                    rows = np.concatenate([p, nn, u], axis=1).astype(np.float32)
                    cols = 8
                else:
                    rows = np.concatenate([p, nn], axis=1).astype(np.float32)
                    cols = 6
                g = groups.get(gkey)
                if g is None:
                    g = {"cols": cols, "rows": [], "tex": imgname, "color": fcol, "mat": mname}
                    groups[gkey] = g
                g["rows"].append(rows)
            n_obj += 1
        finally:
            oe.to_mesh_clear()
    print(f"[{scene_name}] exported objects={n_obj} decimated={n_dec} material_groups={len(groups)} t={time.time()-T0:.0f}s", flush=True)

    glb = GLB()
    tex_idx = {}
    total_tris = 0
    for mname, g in sorted(groups.items()):
        rows = np.concatenate(g["rows"], axis=0)
        uniq, inv = np.unique(rows, axis=0, return_inverse=True)
        idx = inv.astype(np.uint32).reshape(-1, 3)
        cols = g["cols"]
        posT = to_three(uniq[:, 0:3].astype(np.float32))
        nrmT = to_three(uniq[:, 3:6].astype(np.float32))
        total_tris += len(idx)
        attrs = {"POSITION": glb.add_accessor(posT, 5126, "VEC3", 34962, minmax=True),
                 "NORMAL": glb.add_accessor(nrmT, 5126, "VEC3", 34962)}
        if cols == 8:
            attrs["TEXCOORD_0"] = glb.add_accessor(uniq[:, 6:8].astype(np.float32), 5126, "VEC2", 34962)
        if len(uniq) < 65535:
            ia = idx.astype(np.uint16).reshape(-1)
            iacc = glb.add_accessor(ia, 5123, "SCALAR", 34963)
        else:
            iacc = glb.add_accessor(idx.reshape(-1), 5125, "SCALAR", 34963)
        tex = None
        if g["tex"] is not None:
            if g["tex"] not in tex_idx:
                img = bpy.data.images.get(g["tex"])
                b = img_bytes(img) if img else None
                if b:
                    tex_idx[g["tex"]] = glb.add_image(b, g["tex"])
            tex = tex_idx.get(g["tex"])
        mat_i = glb.add_material(g["mat"], color=g["color"], tex=tex)
        glb.add_mesh(mname[:60], [{"attributes": attrs, "indices": iacc, "material": mat_i}])
    size = glb.write(os.path.join(ASSETS, out_name))
    print(f"WROTE {out_name}: {size/1e6:.1f} MB tris={total_tris:,} mats={len(groups)}", flush=True)
    return total_tris

# ============================ exterior ============================
sc1 = bpy.data.scenes['01 · 校园外景']
bpy.context.window.scene = sc1
bpy.context.view_layer.update()

trees = []
for o in sc1.objects:
    if o.type != 'MESH':
        continue
    p = PROTO_DATA.get(o.data.name)
    if p is None:
        continue
    bb = np.array([list(c) for c in o.bound_box], dtype=np.float64)
    M = np.array(o.matrix_world)
    wbb = bb @ M[:3, :3].T + M[:3, 3]
    mn = wbb.min(0); mx = wbb.max(0)
    dx, dy, dz = mx - mn
    trees.append({"p": p, "x": round(float((mn[0] + mx[0]) / 2), 2), "y": round(float((mn[1] + mx[1]) / 2), 2),
                  "z": round(float(mn[2]), 2), "w": round(float(max(dx, dy) * 0.95), 2), "h": round(float(dz), 2)})
json.dump(trees, open(os.path.join(ASSETS, "trees.json"), "w"))
print("trees.json:", len(trees), "instances", flush=True)

def decide_s01(o, t):
    bd = o.data.name
    if o.name.startswith('区块模型'):
        return 3200
    if o.name.startswith('大树 · 悬叶几何'):
        return 4500
    if bd.startswith('秋林共享原型 · 枝干'):
        return 240
    if t <= 1500:
        return None
    if t <= 6000:
        return int(t * 0.6)
    if t <= 20000:
        return 6000
    return int(max(8000, min(t * 0.35, 16000)))

campus_tris = export_scene_render('01 · 校园外景', 'campus.glb',
    lambda o: (o.data.name in PROTO_DATA) or ('伸缩门' in o.name), decide_s01)

if 'campus' in ONLY:
    print("CAMPUS_ONLY_DONE", flush=True)
    sys.exit(0)

# ---- ground collider mesh
bpy.context.window.scene = sc1
bpy.context.view_layer.update()
gpos = []; gtri = []; goff = 0; gn = 0
for o in list(sc1.objects):
    if o.type != 'MESH' or o.hide_render:
        continue
    if '伸缩门' in o.name:
        continue
    cnames = {c.name for c in o.users_collection}
    is_ground = bool(cnames & GROUND_COLLS) or any(k in o.name for k in ('踏步', '台阶'))
    if not is_ground:
        continue
    if any(k in o.name for k in ('水面', '水体', '水底')):
        continue
    oe, me = get_eval_mesh(o, 'dissolve', dissolve_angle=3.0)
    try:
        if len(me.polygons) == 0:
            continue
        pos, nrm, uv, tv, tl, tm = extract_arrays(me, o.matrix_world)
        gpos.append(pos.astype(np.float32)); gtri.append(tv.astype(np.uint32) + goff)
        goff += len(pos); gn += 1
    finally:
        oe.to_mesh_clear()
if gpos:
    P = to_three(np.concatenate(gpos, 0)); I = np.concatenate(gtri, 0).reshape(-1)
    glb = GLB()
    pa = glb.add_accessor(P, 5126, "VEC3", 34962, minmax=True)
    ia = glb.add_accessor(I, 5125, "SCALAR", 34963)
    mi = glb.add_material("ground", (0.5, 0.5, 0.5))
    glb.add_mesh("ground", [{"attributes": {"POSITION": pa}, "indices": ia, "material": mi}])
    glb.write(os.path.join(ASSETS, "ground.glb"))
    print(f"WROTE ground.glb objs={gn} verts={len(P):,} tris={len(I)//3:,}", flush=True)

# ---- obstacle boxes
def boxes_for(scene, skip_ground):
    sc = bpy.data.scenes[scene]
    out = []
    for o in sc.objects:
        if o.type != 'MESH' or o.hide_render:
            continue
        if o.data.name in PROTO_DATA or '伸缩门' in o.name:
            continue
        nm = o.name
        cnames = {c.name for c in o.users_collection}
        is_water = any(k in nm for k in ('水面', '水体'))
        if skip_ground:
            if any('街区外部环境' in c for c in cnames):
                continue
            if cnames & GROUND_COLLS:
                continue
            if any(('植被' in c or '林木' in c or '树' in c or '绿' in c) for c in cnames) and not is_water:
                continue
            if any(k in nm for k in ('划线', '白线', '标线', '落叶', '葉片', '草坪', '文字', '路缘石', '井盖', '轮廓', '阴影', '投影')):
                continue
        M = o.matrix_world
        R = np.array(M.to_3x3(), dtype=np.float64)
        T = np.array(M.translation)
        scales = np.linalg.norm(R, axis=0)
        scales[scales == 0] = 1.0
        bb = np.array([list(c) for c in o.bound_box], dtype=np.float64)
        c_local = (bb.min(0) + bb.max(0)) / 2
        h_local = (bb.max(0) - bb.min(0)) / 2 * scales
        wbb = bb @ R.T + T
        mn = wbb.min(0); mx = wbb.max(0)
        if is_water:
            cx, cy = (mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2
            out.append([round(float(cx), 2), round(float(mn[2] + 0.35), 2), round(float(-cy), 2),
                        round(float((mx[0] - mn[0]) / 2), 2), 0.45, round(float((mx[1] - mn[1]) / 2), 2), 0.0])
            continue
        rz = R[:, 2] / scales[2]
        tilt = abs(rz[0]) + abs(rz[1]) > 0.08
        if not tilt:
            cw = R @ c_local + T
            vx = R[:, 0] / scales[0]
            yaw = math.atan2(vx[1], vx[0])
            hx, hy, hz = float(h_local[0]), float(h_local[1]), float(h_local[2])
            cx, cy, cz = float(cw[0]), float(cw[1]), float(cw[2])
        else:
            cx, cy, cz = float((mn[0] + mx[0]) / 2), float((mn[1] + mx[1]) / 2), float((mn[2] + mx[2]) / 2)
            hx, hz, hy = float((mx[0] - mn[0]) / 2), float((mx[2] - mn[2]) / 2), float((mx[1] - mn[1]) / 2)
            yaw = 0.0
        hgt = 2 * hz
        if hgt < 0.7:
            continue
        if mn[2] > 2.25:
            continue
        if mx[2] < 0.12:
            continue
        if (2 * hx) * (2 * hy) < 0.3:
            continue
        out.append([round(cx, 2), round(cz, 2), round(-cy, 2), round(hx, 2), round(hz, 2), round(hy, 2), round(yaw, 4)])
    return out

boxes = boxes_for('01 · 校园外景', True)
json.dump({"boxes": boxes}, open(os.path.join(ASSETS, "boxes.json"), "w"))
print("boxes.json:", len(boxes), flush=True)
boxes_in = boxes_for('02 · 初中 4 班室内', False)
json.dump({"boxes": boxes_in}, open(os.path.join(ASSETS, "boxes_room.json"), "w"))
print("boxes_room.json:", len(boxes_in), flush=True)

# ============================ classroom ============================
export_scene_render('02 · 初中 4 班室内', 'classroom.glb', lambda o: False, lambda o, t: None)
print("EXPORT_ALL_DONE", round(time.time() - T0, 1), flush=True)
