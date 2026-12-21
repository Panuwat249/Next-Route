# Builds low-poly vehicle models for the navigation view and exports them as .glb (metres, Blender +Y = forward, Z = up)
import bpy, math, sys, os
OUT = sys.argv[sys.argv.index('--') + 1]

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

MATS = {}
def mat(name, rgb, metal=0.0, rough=0.5, emit=None):
    if name in MATS: return MATS[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Metallic'].default_value = metal; b.inputs['Roughness'].default_value = rough
    if emit: b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = 1.5
    MATS[name] = m; return m

def srgb(h):
    h = h.lstrip('#'); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c)

def mesh(name, verts, faces, m, bevel=0.0, seg=2):
    me = bpy.data.meshes.new(name); me.from_pydata(verts, [], faces); me.update()
    o = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(o); o.data.materials.append(m)
    if bevel:
        md = o.modifiers.new('b', 'BEVEL'); md.width = bevel; md.segments = seg; md.limit_method = 'ANGLE'
    return o

def box(name, x0, x1, y0, y1, z0, z1, m, bevel=0.0, seg=2, top=None):
    # top: (x0,x1,y0,y1) for a tapered top face
    tx0, tx1, ty0, ty1 = top or (x0, x1, y0, y1)
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (tx0, ty0, z1), (tx1, ty0, z1), (tx1, ty1, z1), (tx0, ty1, z1)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return mesh(name, v, f, m, bevel, seg)

def cyl(name, r, depth, loc, rot, m, verts=20, bevel=0.0):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object; o.name = name; o.data.materials.append(m)
    if bevel: md = o.modifiers.new('b', 'BEVEL'); md.width = bevel; md.segments = 2
    return o

def sphere(name, r, loc, m, scale=(1, 1, 1), seg=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=r, location=loc)
    o = bpy.context.active_object; o.name = name; o.scale = scale; o.data.materials.append(m); return o

def smooth_all():
    for o in bpy.context.scene.objects:
        if o.type == 'MESH':
            for p in o.data.polygons: p.use_smooth = True

def export(fn):
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, fn), export_format='GLB', use_selection=True, export_apply=True, export_yup=True, export_normals=True, export_texcoords=False, export_cameras=False, export_lights=False)

def wheel(x, y, r, w, tyre, rim):
    cyl('tyre', r, w, (x, y, r), (0, math.pi / 2, 0), tyre, 24, bevel=.04)
    cyl('rim', r * .62, w + .02, (x, y, r), (0, math.pi / 2, 0), rim, 16)

# ---------------- car: a modern sedan, 4.6 x 1.82 x 1.45 m ----------------
reset(); MATS.clear()
paint, glass, tyre, rim = mat('paint', srgb('#1f6fe5'), .55, .28), mat('glass', srgb('#1b2633'), .2, .08), mat('tyre', srgb('#1a1a1a'), 0, .85), mat('rim', srgb('#c9ced6'), .9, .3)
trim, head, tail, plate = mat('trim', srgb('#22272e'), .1, .6), mat('head', srgb('#f4f7ff'), 0, .2, srgb('#ffffff')), mat('tail', srgb('#c8102e'), 0, .3, srgb('#ff1a2e')), mat('plate', srgb('#f2f2f2'), 0, .6)
W, L = .91, 2.3
def prof(name, pts, hw, m, bevel=.06, seg=3):
    # extrude a side profile [(y, z)] across the car; hw(z) = half width at height z (tumblehome)
    n = len(pts); v = [(-hw(z), y, z) for y, z in pts] + [(hw(z), y, z) for y, z in pts]
    f = [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return mesh(name, v, f, m, bevel, seg)
lower = [(-2.3, .3), (-2.33, .6), (-2.22, .84), (-1.4, .93), (1.05, .93), (2.18, .78), (2.33, .6), (2.3, .3)]
prof('body', lower, lambda z: W if z < .8 else W - (z - .8) * .4, paint, bevel=.1, seg=4)
prof('glasshouse', [(-1.55, .92), (-.68, 1.39), (.22, 1.42), (1.08, .92)], lambda z: .84 - (z - .92) * .55, glass, bevel=.07, seg=3)
prof('roof', [(-.6, 1.37), (-.55, 1.44), (.18, 1.46), (.25, 1.4)], lambda z: .6, paint, bevel=.03, seg=2)
box('skirt', -W + .03, W - .03, -L + .1, L - .1, .22, .34, trim, bevel=.04)
box('pillarB', -W + .14, W - .14, -.3, -.2, .93, 1.36, paint, top=(-.58, .58, -.3, -.2))
for x in (-.62, .62):
    box('headlamp', x - .24, x + .2, L - .05, L + .04, .64, .74, head, bevel=.02)
    box('taillamp', x - .26, x + .26, -L - .06, -L + .02, .68, .8, tail, bevel=.02)
box('grille', -.42, .42, L - .03, L + .03, .4, .54, trim, bevel=.02)
box('plateF', -.26, .26, L + .01, L + .04, .3, .42, plate); box('plateR', -.26, .26, -L - .04, -L - .01, .44, .56, plate)
for side in (-1, 1): box('mirror', side * (W - .02) - .08, side * (W - .02) + .08, .86, .98, .95, 1.06, paint, bevel=.02)
for y in (1.42, -1.38):
    for x in (-W + .1, W - .1): wheel(x, y, .34, .24, tyre, rim)
smooth_all(); export('car.glb')

# ---------------- motorcycle (scooter) with rider, 1.9 m long ----------------
reset(); MATS.clear()
body, seat, tyre, rim, skin = mat('mbody', srgb('#1f6fe5'), .5, .3), mat('seat', srgb('#202428'), 0, .7), mat('tyre', srgb('#1a1a1a'), 0, .85), mat('rim', srgb('#b8bec7'), .9, .3), mat('skin', srgb('#d9a37c'), 0, .7)
shirt, pants, helmet, visor, head = mat('shirt', srgb('#f28c28'), 0, .8), mat('pants', srgb('#2d3a4f'), 0, .8), mat('helmet', srgb('#f4f5f7'), .1, .25), mat('visor', srgb('#1b2633'), .3, .1), mat('head', srgb('#f4f7ff'), 0, .2, srgb('#ffffff'))
for y in (.66, -.66): wheel(0, y, .28, .1, tyre, rim)
box('floor', -.2, .2, -.45, .45, .3, .42, body, bevel=.05)
box('front', -.22, .22, .35, .7, .3, 1.0, body, bevel=.08, top=(-.18, .18, .45, .62))
box('rear', -.22, .22, -.85, -.2, .42, .8, body, bevel=.1, top=(-.18, .18, -.75, -.25))
box('seat', -.18, .18, -.72, -.15, .8, .9, seat, bevel=.05)
box('bar', -.38, .38, .5, .56, 1.08, 1.12, seat); box('lamp', -.08, .08, .7, .74, .78, .9, head)
box('legL', -.2, -.06, -.3, .1, .42, .85, pants, bevel=.04); box('legR', .06, .2, -.3, .1, .42, .85, pants, bevel=.04)
box('torso', -.2, .2, -.5, -.2, .85, 1.45, shirt, bevel=.08, top=(-.18, .18, -.4, -.12))
box('armL', -.26, -.17, -.3, .5, 1.12, 1.3, shirt, bevel=.04); box('armR', .17, .26, -.3, .5, 1.12, 1.3, shirt, bevel=.04)
sphere('helmet', .16, (0, -.26, 1.6), helmet, (1, 1.1, 1)); box('visor', -.11, .11, -.14, -.08, 1.53, 1.64, visor)
smooth_all(); export('moto.glb')

# ---------------- pedestrian, 1.7 m ----------------
reset(); MATS.clear()
skin, shirt, pants, shoe, hair = mat('skin', srgb('#d9a37c'), 0, .7), mat('shirt', srgb('#1f6fe5'), 0, .8), mat('pants', srgb('#2d3a4f'), 0, .8), mat('shoe', srgb('#f4f5f7'), 0, .6), mat('hair', srgb('#1d1a18'), 0, .8)
box('legL', -.17, -.03, -.12, .12, .08, .86, pants, bevel=.05, top=(-.15, -.04, -.1, .1)); box('legR', .03, .17, -.12, .12, .08, .86, pants, bevel=.05, top=(.04, .15, -.1, .1))
box('shoeL', -.17, -.03, -.12, .2, 0, .09, shoe, bevel=.03); box('shoeR', .03, .17, -.12, .2, 0, .09, shoe, bevel=.03)
box('torso', -.22, .22, -.13, .13, .84, 1.42, shirt, bevel=.08, top=(-.24, .24, -.12, .12))
box('armL', -.32, -.22, -.07, .07, .86, 1.4, shirt, bevel=.04); box('armR', .22, .32, -.07, .07, .86, 1.4, shirt, bevel=.04)
sphere('head', .12, (0, 0, 1.56), skin, (1, 1.05, 1.1)); sphere('hair', .125, (0, -.02, 1.6), hair, (1.02, 1.05, .8))
smooth_all(); export('walk.glb')
