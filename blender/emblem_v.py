# V-wing emblem (the user's own design, traced from their reference video): glass blades with neon edges.
# Run: blender -b -P emblem_v.py -- <out.glb> [preview.png]
# Same object names as emblem.py so the web code is unchanged: Glass, Neon.
import bpy, bmesh, sys, math
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "emblem.glb"
PREVIEW = argv[1] if len(argv) > 1 else None

bpy.ops.wm.read_factory_settings(use_empty=True)
scn = bpy.context.scene

# right-half outlines, traced on a 1080x740 crop of the reference (centre x=540, y=370)
S = 518.0
def P(pts): return [Vector(((x - 540) / S, (370 - y) / S)) for x, y in pts]
RIGHT = [
    # upper wing: outer tip to the hooked end, filled blade
    P([(648, 210), (760, 172), (900, 124), (1058, 70), (990, 116), (890, 176), (812, 228), (764, 262), (744, 284), (748, 298), (734, 296), (712, 268), (680, 236)]),
    # neck: from the wing down to the centre point
    P([(664, 212), (616, 230), (582, 264), (562, 312), (553, 356), (548, 330), (556, 290), (578, 252), (622, 220), (654, 204)]),
    # lower blade: outer tip to the centre bar
    P([(996, 178), (862, 276), (722, 380), (612, 448), (566, 458), (552, 452), (540, 446), (540, 474), (556, 480), (618, 470), (730, 400), (872, 298)]),
    # spike: from the bar down to the bottom point
    P([(606, 498), (586, 562), (562, 640), (545, 720), (548, 640), (566, 560), (590, 500)]),
    # side fin
    P([(748, 396), (702, 452), (654, 514), (622, 566), (630, 540), (676, 478), (728, 414)]),
    # small chevron under the bar
    P([(540, 500), (562, 494), (588, 486), (604, 492), (580, 504), (556, 514), (540, 520)]),
]
SHAPES = RIGHT + [[Vector((-v.x, v.y)) for v in reversed(s)] for s in RIGHT]

def mat(name, color, emit=0.0, rough=0.08, metal=0.0, trans=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*color, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal; b.inputs["Transmission Weight"].default_value = trans
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1); b.inputs["Emission Strength"].default_value = emit
    return m
M_GLASS = mat("GlassMat", (0.04, 0.06, 0.16), rough=0.05, metal=0.3, trans=0.3)
M_NEON = mat("NeonMat", (0.15, 0.28, 1.0), emit=16)

def smooth_outline(pts, iters=2):
    """Chaikin corner cutting so the traced outline reads as smooth curves"""
    for _ in range(iters):
        out = []
        for i in range(len(pts)):
            a, b = pts[i], pts[(i + 1) % len(pts)]
            out += [a.lerp(b, 0.25), a.lerp(b, 0.75)]
        pts = out
    return pts

def select_only(o):
    for x in bpy.context.selected_objects: x.select_set(False)
    o.select_set(True); bpy.context.view_layer.objects.active = o

glass_parts, neon_parts = [], []
for k, shape in enumerate(SHAPES):
    pts = smooth_outline(shape)
    bm = bmesh.new()
    f = bm.faces.new([bm.verts.new((p.x, p.y, 0)) for p in pts])
    bmesh.ops.recalc_face_normals(bm, faces=[f])
    bmesh.ops.triangulate(bm, faces=[f])
    me = bpy.data.meshes.new(f"G{k}"); bm.to_mesh(me); bm.free()
    g = bpy.data.objects.new(f"G{k}", me); scn.collection.objects.link(g)
    sol = g.modifiers.new("t", "SOLIDIFY"); sol.thickness = 0.07; sol.offset = 0
    bv = g.modifiers.new("b", "BEVEL"); bv.width = 0.012; bv.segments = 3; bv.limit_method = "ANGLE"
    select_only(g); bpy.ops.object.modifier_apply(modifier="t"); bpy.ops.object.modifier_apply(modifier="b")
    for pf in g.data.polygons: pf.use_smooth = True
    g.data.materials.append(M_GLASS)
    glass_parts.append(g)
    # neon tube along the front outline
    cu = bpy.data.curves.new(f"N{k}", "CURVE"); cu.dimensions = "3D"; cu.bevel_depth = 0.0032; cu.bevel_resolution = 3
    sp = cu.splines.new("POLY"); sp.points.add(len(pts) - 1)
    for i, p in enumerate(pts): sp.points[i].co = (p.x, p.y, 0.037, 1)
    sp.use_cyclic_u = True
    n = bpy.data.objects.new(f"N{k}", cu); scn.collection.objects.link(n)
    select_only(n); bpy.ops.object.convert(target="MESH")
    n = bpy.context.view_layer.objects.active; n.data.materials.clear(); n.data.materials.append(M_NEON)
    for p in n.data.polygons: p.use_smooth = True
    neon_parts.append(n)

def join(objs, name):
    for x in bpy.context.selected_objects: x.select_set(False)
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join(); o = bpy.context.view_layer.objects.active
    o.name = o.data.name = name; return o

glass = join(glass_parts, "Glass")
neon = join(neon_parts, "Neon")
root = bpy.data.objects.new("Emblem", None); scn.collection.objects.link(root)
glass.parent = root; neon.parent = root
root.rotation_euler = (math.radians(90), 0, 0)

for x in bpy.context.selected_objects: x.select_set(False)
for o in (root, glass, neon): o.select_set(True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", use_selection=True, export_apply=True,
                          export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6)
print("exported", OUT, len(glass.data.polygons) + len(neon.data.polygons), "faces")

if PREVIEW:
    w = bpy.data.worlds.new("W"); w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (0.002, 0.002, 0.004, 1); scn.world = w
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam")); scn.collection.objects.link(cam)
    cam.location = (0, -5.2, 0); cam.rotation_euler = (math.radians(90), 0, 0); scn.camera = cam
    L = bpy.data.objects.new("L", bpy.data.lights.new("L", "AREA")); L.data.energy = 200; L.data.size = 4
    L.location = (2, -3, 3); scn.collection.objects.link(L)
    L.rotation_euler = (Vector((0, 0, 0)) - L.location).to_track_quat("-Z", "Y").to_euler()
    scn.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "CYCLES"
    scn.render.resolution_x, scn.render.resolution_y = 1080, 740
    scn.render.filepath = PREVIEW; bpy.ops.render.render(write_still=True); print("preview", PREVIEW)
