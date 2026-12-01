# Glass Merkle tree for the "pool" section: 16 note leaves hashed up to a root, one proof path lit.
# Run: blender -b -P tree.py -- <out.jpg-or-png> [samples]
import bpy, sys, math
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "tree.png"
SAMPLES = int(argv[1]) if len(argv) > 1 else 64

bpy.ops.wm.read_factory_settings(use_empty=True)
s = bpy.context.scene
s.render.engine = "CYCLES"; s.cycles.samples = SAMPLES; s.cycles.use_denoising = True
s.render.resolution_x, s.render.resolution_y = 1800, 1000
s.view_settings.view_transform = "AgX"; s.view_settings.look = "AgX - Medium High Contrast"
w = bpy.data.worlds.new("W"); w.use_nodes = True
w.node_tree.nodes["Background"].inputs[0].default_value = (0.0016, 0.0019, 0.0035, 1); s.world = w

def mat(name, color, rough=0.2, metal=0.0, emit=0.0, trans=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*color, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal; b.inputs["Transmission Weight"].default_value = trans
    if emit: b.inputs["Emission Color"].default_value = (*color, 1); b.inputs["Emission Strength"].default_value = emit
    return m
GLASS = mat("glass", (0.3, 0.38, 0.7), rough=0.03, trans=1.0)
DARK = mat("dark", (0.03, 0.04, 0.07), rough=0.25, metal=0.6)
NEON = mat("neon", (0.16, 0.3, 1.0), emit=12)
DIM = mat("dim", (0.1, 0.14, 0.3), emit=0.8)
FLOOR = mat("floor", (0.01, 0.012, 0.02), rough=0.35, metal=0.3)

def node(loc, size, m):
    bpy.ops.mesh.primitive_cube_add(size=size, location=loc); o = bpy.context.object
    bv = o.modifiers.new("b", "BEVEL"); bv.width = size * 0.18; bv.segments = 4
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(m); return o

def link(a, b, r, m):
    a, b = Vector(a), Vector(b); d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=r, depth=d.length, location=(a + b) / 2)
    o = bpy.context.object; o.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    o.data.materials.append(m); return o

LEVELS = 5            # 16 leaves -> root
PATH_LEAF = 5         # the note being spent
pos = {}
for lvl in range(LEVELS):
    n = 2 ** (LEVELS - 1 - lvl)
    span = 15.0
    for i in range(n):
        x = (i + 0.5) / n * span - span / 2
        z = 0.5 + lvl * 1.55
        pos[(lvl, i)] = (x, 0, z)
path = {(lvl, PATH_LEAF >> lvl) for lvl in range(LEVELS)}
sibs = {(lvl, (PATH_LEAF >> lvl) ^ 1) for lvl in range(LEVELS - 1)}
for (lvl, i), p in pos.items():
    size = 0.55 if lvl == 0 else 0.42 + lvl * 0.04
    on = (lvl, i) in path
    node(p, size, GLASS if not on else GLASS)
    # an inner core: lit on the proof path, dim on siblings, dark elsewhere
    node(p, size * 0.45, NEON if on else DIM if (lvl, i) in sibs else DARK)
    if lvl > 0:
        for c in (2 * i, 2 * i + 1):
            lit = on and (lvl - 1, c) in path
            link(pos[(lvl - 1, c)], p, 0.035 if lit else 0.02, NEON if lit else DARK)

bpy.ops.mesh.primitive_plane_add(size=80, location=(0, 0, 0)); bpy.context.object.data.materials.append(FLOOR)

def light(loc, e, col, size, tgt):
    L = bpy.data.objects.new("L", bpy.data.lights.new("L", "AREA")); s.collection.objects.link(L)
    L.data.energy = e; L.data.color = col; L.data.size = size; L.location = loc
    L.rotation_euler = (Vector(tgt) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
light((6, -8, 10), 1600, (0.7, 0.78, 1.0), 6, (0, 0, 3))
light((-9, -3, 4), 500, (0.3, 0.42, 1.0), 6, (0, 0, 3))
light((0, 8, 6), 900, (0.45, 0.5, 1.0), 10, (0, 0, 3))

c = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam")); s.collection.objects.link(c)
c.data.lens = 40; c.location = (4.5, -15.5, 6.2)
c.rotation_euler = (Vector((0, 0, 3.4)) - c.location).to_track_quat("-Z", "Y").to_euler(); s.camera = c
c.data.dof.use_dof = True; c.data.dof.focus_distance = 16.5; c.data.dof.aperture_fstop = 3.2

s.render.filepath = OUT; bpy.ops.render.render(write_still=True); print("wrote", OUT)
