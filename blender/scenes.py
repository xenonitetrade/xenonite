# Still renders for the XENONITE landing sections (original art).
# Run: blender -b -P scenes.py -- <out_dir> [samples]
# Writes: notes.png (shielded note coins on pedestals), vault.png (keeper vault cube), stack.png (note stack)
import bpy, bmesh, sys, math, os
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else "."
SAMPLES = int(argv[1]) if len(argv) > 1 else 96
BG = (0.0013, 0.0016, 0.0030)

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    s = bpy.context.scene
    s.render.engine = "CYCLES"; s.cycles.samples = SAMPLES; s.cycles.use_denoising = True
    s.render.resolution_x, s.render.resolution_y = 1400, 1000
    s.view_settings.view_transform = "AgX"; s.view_settings.look = "AgX - Medium High Contrast"
    w = bpy.data.worlds.new("W"); w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (*BG, 1)
    s.world = w
    make_mats()
    return s

def mat(name, color, rough=0.3, metal=0.0, emit=0.0, trans=0.0, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*color, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal; b.inputs["Transmission Weight"].default_value = trans
    b.inputs["Coat Weight"].default_value = coat
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1); b.inputs["Emission Strength"].default_value = emit
    return m

def bevel(o, w=0.03, seg=4):
    md = o.modifiers.new("b", "BEVEL"); md.width = w; md.segments = seg; md.limit_method = "ANGLE"
    for p in o.data.polygons: p.use_smooth = True
    return o

def box(name, size, loc, m, bw=0.02):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc); o = bpy.context.object; o.name = name
    o.scale = size; bpy.ops.object.transform_apply(scale=True)
    o.data.materials.append(m); return bevel(o, bw)

def light(kind, loc, energy, color=(1, 1, 1), size=2.0, target=(0, 0, 0)):
    L = bpy.data.objects.new(kind, bpy.data.lights.new(kind, kind)); bpy.context.scene.collection.objects.link(L)
    L.data.energy = energy; L.data.color = color
    if kind == "AREA": L.data.size = size
    L.location = loc; L.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return L

def camera(loc, target, lens=50):
    c = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam")); bpy.context.scene.collection.objects.link(c)
    c.data.lens = lens; c.location = loc
    c.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = c; return c

def coin(loc, r=0.55, h=0.12, m=None, rim=None, tilt=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=r, depth=h, location=loc, rotation=tilt)
    o = bpy.context.object; o.data.materials.append(m); bevel(o, 0.025, 5)
    # crescent relief on the face: boolean a smaller offset cylinder out of a raised disk
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=r * 0.62, depth=h * 0.5, location=(0, 0, h * 0.55))
    disk = bpy.context.object
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=r * 0.52, depth=h, location=(r * 0.26, r * 0.1, h * 0.55))
    cut = bpy.context.object
    b = disk.modifiers.new("x", "BOOLEAN"); b.object = cut; b.operation = "DIFFERENCE"
    bpy.context.view_layer.objects.active = disk; bpy.ops.object.modifier_apply(modifier="x")
    bpy.data.objects.remove(cut)
    disk.data.materials.append(rim); bevel(disk, 0.01, 3)
    disk.parent = o
    return o

def make_mats():
    global M_PED, M_PED2, M_SILVER, M_GLASS, M_NEON, M_AMBER
    M_PED = mat("Ped", (0.018, 0.02, 0.03), rough=0.32, metal=0.2, coat=0.4)
    M_PED2 = mat("Ped2", (0.03, 0.035, 0.05), rough=0.5)
    M_SILVER = mat("Silver", (0.62, 0.66, 0.78), rough=0.18, metal=1.0)
    M_GLASS = mat("Glass", (0.25, 0.32, 0.6), rough=0.04, trans=1.0)
    M_NEON = mat("Neon", (0.22, 0.34, 1.0), emit=14)
    M_AMBER = mat("Amber", (1.0, 0.6, 0.18), emit=6)

os.makedirs(OUT, exist_ok=True)

def render(name):
    bpy.context.scene.render.filepath = os.path.join(OUT, name)
    bpy.ops.render.render(write_still=True); print("wrote", name)

# ---------- 1. notes on stepped pedestals ----------
s = reset()
box("P1", (2.2, 2.2, 0.9), (-1.0, 0.3, 0.45), M_PED)
box("P2", (1.7, 1.7, 1.6), (1.2, 0.9, 0.8), M_PED)
box("P3", (2.6, 1.4, 0.35), (0.2, -1.4, 0.175), M_PED2)
box("Floor", (30, 30, 0.1), (0, 0, -0.05), M_PED2, 0.0)
c1 = coin((1.2, 0.9, 2.05), r=0.62, h=0.13, m=M_SILVER, rim=M_SILVER, tilt=(math.radians(72), 0, math.radians(-25)))
coin((-1.0, 0.3, 0.98), r=0.5, h=0.1, m=M_GLASS, rim=M_NEON)
coin((-1.15, 0.45, 1.09), r=0.5, h=0.1, m=M_GLASS, rim=M_NEON)
coin((0.25, -1.4, 0.42), r=0.42, h=0.09, m=M_SILVER, rim=M_SILVER)
box("Strip", (2.4, 0.03, 0.02), (0.2, -0.69, 0.355), M_NEON, 0.005)
light("AREA", (3.5, -3.5, 5.5), 900, (0.75, 0.82, 1.0), 2.5, (0, 0.3, 1))
light("AREA", (-4, 2, 3), 260, (0.3, 0.42, 1.0), 3, (0, 0, 1))
light("AREA", (0, 4, 4), 500, (0.55, 0.6, 1.0), 4, (0, 0, 1))
camera((5.4, -6.2, 4.6), (0.1, 0.1, 0.95), 52)
render("notes.png")

# ---------- 2. vault cube with a crescent keyhole ----------
s = reset()
box("Floor", (30, 30, 0.1), (0, 0, -0.05), M_PED2, 0.0)
box("Ped", (2.4, 2.4, 0.6), (0, 0, 0.3), M_PED)
cube = box("Vault", (1.5, 1.5, 1.5), (0, 0, 1.35), M_SILVER, 0.09)
# recessed crescent on the front face
bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=0.42, depth=0.2, location=(0, -0.76, 1.35), rotation=(math.radians(90), 0, 0))
hole = bpy.context.object
bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=0.36, depth=0.4, location=(0.2, -0.76, 1.42), rotation=(math.radians(90), 0, 0))
cut = bpy.context.object
b = hole.modifiers.new("x", "BOOLEAN"); b.object = cut; b.operation = "DIFFERENCE"
bpy.context.view_layer.objects.active = hole; bpy.ops.object.modifier_apply(modifier="x"); bpy.data.objects.remove(cut)
hole.data.materials.append(M_NEON)
box("Seam", (1.52, 1.52, 0.02), (0, 0, 1.9), M_NEON, 0.004)
light("AREA", (3, -4, 5), 800, (0.75, 0.82, 1.0), 2.5, (0, 0, 1.3))
light("AREA", (-4, -1, 2.5), 220, (0.3, 0.42, 1.0), 3, (0, 0, 1.2))
light("AREA", (0, 4, 4), 400, (0.5, 0.55, 1.0), 4, (0, 0, 1))
camera((3.6, -5.4, 3.4), (0, 0, 1.2), 55)
render("vault.png")

# ---------- 3. a leaning stack of notes ----------
s = reset()
box("Floor", (30, 30, 0.1), (0, 0, -0.05), M_PED2, 0.0)
for i in range(7):
    coin((math.sin(i * 1.3) * 0.06, math.cos(i * 0.9) * 0.06, 0.07 + i * 0.125), r=0.6, h=0.11, m=M_GLASS if i % 2 else M_SILVER, rim=M_NEON if i == 6 else M_SILVER, tilt=(0, 0, i * 0.3))
coin((1.25, -0.4, 0.4), r=0.6, h=0.11, m=M_SILVER, rim=M_SILVER, tilt=(math.radians(70), 0, math.radians(30)))
light("AREA", (3, -4, 5), 800, (0.75, 0.82, 1.0), 2.5, (0, 0, 0.6))
light("AREA", (-4, 0, 2), 300, (0.3, 0.42, 1.0), 3, (0, 0, 0.6))
light("POINT", (0, 0, 1.4), 60, (0.25, 0.35, 1.0))
camera((3.4, -4.6, 2.6), (0.35, 0, 0.55), 55)
render("stack.png")
