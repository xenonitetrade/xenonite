# XENONITE emblem: a glass crescent inside two swept orbit blades, neon edges.
# Run: blender -b -P emblem.py -- <out.glb> [preview.png]
# Named meshes the web uses: Glass (crescent body), Neon (edge tubes), Blade (orbit blades), BladeNeon.
import bpy, bmesh, sys, math
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "emblem.glb"
PREVIEW = argv[1] if len(argv) > 1 else None

bpy.ops.wm.read_factory_settings(use_empty=True)
scn = bpy.context.scene

def mat(name, color, emit=0.0, rough=0.08, metal=0.0, trans=0.0, alpha=1.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Transmission Weight"].default_value = trans
    b.inputs["Alpha"].default_value = alpha
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = emit
    return m

M_GLASS = mat("GlassMat", (0.05, 0.07, 0.16), rough=0.05, trans=0.6)
M_NEON = mat("NeonMat", (0.22, 0.36, 1.0), emit=18)
M_BLADE = mat("BladeMat", (0.06, 0.08, 0.18), rough=0.12, metal=0.6)

def apply_all(o):
    bpy.context.view_layer.objects.active = o
    for md in list(o.modifiers):
        bpy.ops.object.modifier_apply(modifier=md.name)

def select_only(o):
    for x in bpy.context.selected_objects: x.select_set(False)
    o.select_set(True); bpy.context.view_layer.objects.active = o

# ---------------- crescent body ----------------
def crescent_outline(R=1.0, r=0.84, off=Vector((0.40, 0.16)), n=220):
    """points of the crescent = outer disk minus inner disk, counter-clockwise"""
    pts = []
    inside_inner = lambda p: (p - off).length < r
    inside_outer = lambda p: p.length < R
    for i in range(n):
        a = 2 * math.pi * i / n
        p = Vector((R * math.cos(a), R * math.sin(a)))
        if not inside_inner(p): pts.append(("o", a, p))
    # find the arc of the outer circle outside the inner disk, ordered
    outer = [p for k, a, p in pts]
    # rotate list so it starts right after a gap
    idx = [i for i in range(len(pts)) if abs(((pts[i][1] - pts[i - 1][1]) % (2 * math.pi))) > 2.5 * 2 * math.pi / n]
    s = idx[0] if idx else 0
    outer = outer[s:] + outer[:s]
    # inner arc, inside the outer disk, walked backwards
    inner = []
    for i in range(n):
        a = -2 * math.pi * i / n
        p = off + Vector((r * math.cos(a), r * math.sin(a)))
        if inside_outer(p): inner.append((a, p))
    # order inner from the end of outer to its start
    e, b = outer[-1], outer[0]
    inner.sort(key=lambda t: t[0])
    ip = [p for a, p in inner]
    if (ip[0] - e).length > (ip[-1] - e).length: ip.reverse()
    return outer + ip

pts = crescent_outline()
bm = bmesh.new()
vs = [bm.verts.new((p.x, p.y, 0)) for p in pts]
f = bm.faces.new(vs)
bmesh.ops.recalc_face_normals(bm, faces=[f])
me = bpy.data.meshes.new("Glass"); bm.to_mesh(me); bm.free()
glass = bpy.data.objects.new("Glass", me); scn.collection.objects.link(glass)
sol = glass.modifiers.new("t", "SOLIDIFY"); sol.thickness = 0.16; sol.offset = 0
bev = glass.modifiers.new("b", "BEVEL"); bev.width = 0.045; bev.segments = 4; bev.limit_method = "ANGLE"
apply_all(glass)
glass.data.materials.append(M_GLASS)
for p in glass.data.polygons: p.use_smooth = True

# ---------------- neon edge tubes (front + back outline) ----------------
def tube(name, points, radius, material, closed=True, taper=None):
    cu = bpy.data.curves.new(name, "CURVE"); cu.dimensions = "3D"
    cu.bevel_depth = radius; cu.bevel_resolution = 4; cu.use_fill_caps = True
    sp = cu.splines.new("POLY"); sp.points.add(len(points) - 1)
    for i, p in enumerate(points):
        sp.points[i].co = (p.x, p.y, p.z, 1)
        if taper: sp.points[i].radius = taper(i / (len(points) - 1))
    sp.use_cyclic_u = closed
    o = bpy.data.objects.new(name, cu); scn.collection.objects.link(o)
    select_only(o); bpy.ops.object.convert(target="MESH")
    o = bpy.context.view_layer.objects.active
    o.data.materials.clear(); o.data.materials.append(material)
    for p in o.data.polygons: p.use_smooth = True
    return o

# outline pulled slightly in so the tube sits on the bevel
c = sum(pts, Vector((0, 0))) / len(pts)
ring = [Vector((p.x, p.y, 0)) for p in pts[::2]]
neon_f = tube("NeonF", [p + Vector((0, 0, 0.085)) for p in ring], 0.018, M_NEON)
neon_b = tube("NeonB", [p + Vector((0, 0, -0.085)) for p in ring], 0.012, M_NEON)

# ---------------- orbit blades: two swept arcs with pointed ends ----------------
def arc(a0, a1, rx, ry, n=90, z=0.0, tilt=0.0):
    out = []
    for i in range(n):
        t = i / (n - 1); a = a0 + (a1 - a0) * t
        out.append(Vector((rx * math.cos(a), ry * math.sin(a), z + tilt * math.sin(a))))
    return out
blade_taper = lambda t: max(0.02, math.sin(math.pi * t) ** 0.6)
blades, bneons = [], []
for k, (a0, a1) in enumerate([(math.radians(200), math.radians(335)), (math.radians(20), math.radians(155))]):
    pts_a = arc(a0, a1, 1.55, 1.38, tilt=0.12)
    blades.append(tube(f"Blade{k}", pts_a, 0.07, M_BLADE, closed=False, taper=blade_taper))
    bneons.append(tube(f"BladeNeon{k}", [p + Vector((0, 0, 0.055)) for p in pts_a], 0.016, M_NEON, closed=False, taper=blade_taper))

def join(objs, name):
    for x in bpy.context.selected_objects: x.select_set(False)
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join(); o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name; return o

neon = join([neon_f, neon_b], "Neon")
blade = join(blades, "Blade")
bneon = join(bneons, "BladeNeon")

root = bpy.data.objects.new("Emblem", None); scn.collection.objects.link(root)
for o in (glass, neon, blade, bneon): o.parent = root
# stand it up facing -Y (glTF exports +Y up; the web camera looks down -Z)
root.rotation_euler = (math.radians(90), 0, 0)

# ---------------- export ----------------
for x in bpy.context.selected_objects: x.select_set(False)
for o in (root, glass, neon, blade, bneon): o.select_set(True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_apply=True,
                          export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6)
print("exported", OUT, sum(len(o.data.polygons) for o in (glass, neon, blade, bneon)), "faces")

# ---------------- optional preview render ----------------
if PREVIEW:
    w = bpy.data.worlds.new("W"); w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.002, 0.002, 0.004, 1)
    scn.world = w
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam")); scn.collection.objects.link(cam)
    cam.location = (0, -6.2, 0.4); cam.rotation_euler = (math.radians(86), 0, 0); scn.camera = cam
    for loc, e in [((-3, -2, 3), 300), ((3, -1, -2), 120), ((0, 3, 1), 500)]:
        L = bpy.data.objects.new("L", bpy.data.lights.new("L", "AREA")); L.data.energy = e; L.data.size = 3
        L.data.color = (0.5, 0.6, 1.0); L.location = loc; scn.collection.objects.link(L)
        L.rotation_euler = (Vector((0, 0, 0)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    scn.render.engine = "CYCLES"; scn.cycles.samples = 64; scn.cycles.use_denoising = True
    scn.render.resolution_x, scn.render.resolution_y = 1100, 800
    scn.view_settings.view_transform = "AgX"
    scn.render.filepath = PREVIEW; bpy.ops.render.render(write_still=True)
    print("preview", PREVIEW)
