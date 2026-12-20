"""U1–U2. Run in a fresh background Blender with --factory-startup.
Dimensions in cm, (right, forward, up). Keep the legacy army assets separate.
"""
from math import sin, cos, pi, tau
from pathlib import Path
import bpy
import bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree
import numpy as np

ROOT = Path(__file__).resolve().parents[2] / 'assets/blender/guard'
ROOT.mkdir(exist_ok=True)
if not bpy.app.background:
    raise RuntimeError('Use a separate Blender background process')
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.name = 'Guard | Shield line'
scene.render.engine = 'CYCLES'
bpy.context.preferences.filepaths.save_version = 0

# sRGB base, roughness, metallic. Same tile order in the packed texture.
palette = {
    'plate': ('778692', .39, .62), 'ridge': ('c9d1d3', .3, .65),
    'iron': ('475362', .5, .55), 'gold': ('b39057', .39, .59),
    'mail': ('45454a', .54, .52), 'strap': ('582f1f', .61, 0),
    'boot': ('37221f', .66, 0), 'glove': ('302025', .66, 0),
    'blue': ('254981', .79, 0), 'hem': ('4972ac', .7, 0),
    'enamel': ('203766', .46, .12), 'ivory': ('e6dfbd', .55, .13),
    'black': ('131520', .88, 0), 'wood': ('6c4330', .78, 0),
    'lining': ('162645', .83, 0), 'cloth': ('43393a', .88, 0),
}
materials = {}
for label, (color, rough, metal) in palette.items():
    material = bpy.data.materials.new(label)
    material.diffuse_color = [((int(color[i:i+2], 16)/255 + .055)/1.055)**2.4 for i in (0, 2, 4)] + [1]
    material.roughness, material.metallic = rough, metal
    materials[label] = material

def xyz(p):
    return Vector((p[0], -p[1], p[2])) * .01

def mesh(name, points, faces, colors, uv, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata([xyz(p) for p in points], [], faces)
    for key in dict.fromkeys(colors):
        data.materials.append(materials[key])
    layer = data.uv_layers.new().data
    for face, color, coords in zip(data.polygons, colors, uv):
        face.material_index = data.materials.find(color)
        face.use_smooth = smooth and len(face.vertices) == 4
        tile = list(palette).index(color)
        for loop, (u, v) in zip(face.loop_indices, coords):
            layer[loop].uv = ((tile % 4 + .025 + .95*u)/4, (tile//4 + .025 + .95*v)/4)
    bm = bmesh.new()
    bm.from_mesh(data)
    # An uncapped sleeve has no volume. Its authored winding already faces out.
    if all(e.is_manifold for e in bm.edges):
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    for edge in bm.edges:
        if edge.calc_face_angle(0) > .9:
            edge.smooth = False
    bm.to_mesh(data)
    bm.free()
    obj = bpy.data.objects.new(name, data)
    collection.objects.link(obj)
    obj['joint'] = joint
    return obj

def rings(name, rows, colors, smooth=True, caps=True):
    n, m = len(rows[0]), len(rows)
    if isinstance(colors, str):
        colors = [colors]*(m-1)
    faces, shades, uvs = [], [], []
    for j in range(m-1):
        for i in range(n):
            a, b = j*n+i, j*n+(i+1)%n
            faces.append([a,b,b+n,a+n])
            shades.append(colors[j])
            u, v, du, dv = i/n, j/(m-1), 1/n, 1/(m-1)
            uvs.append([(u,v),(u+du,v),(u+du,v+dv),(u,v+dv)])
    if caps:
        for j in (0,m-1):
            faces.append(list(range(j*n,j*n+n)))
            shades.append(colors[0 if not j else -1])
            uvs.append([(.5+.48*sin(tau*i/n),.5+.48*cos(tau*i/n)) for i in range(n)])
    return mesh(name, sum(rows, []), faces, shades, uvs, smooth)

def loft(name, rows, colors, n=10, warp=None, caps=True):
    # Height, width and depth radii, horizontal and depth centre.
    n *= detail
    def point(row,a):
        z,w,d,x,y = row
        p = (x+w*sin(a), y+d*cos(a), z)
        return warp(*p,a) if warp else p
    return rings(name, [[point(row, tau*i/n) for i in range(n)] for row in rows], colors, caps=caps)

def rod(name,a,b,r,color,n=6,end=None):
    a,b = Vector(a),Vector(b)
    axis = (b-a).normalized()
    u = axis.orthogonal().normalized()
    v = axis.cross(u)
    n *= detail
    return rings(name, [[p+size*(u*cos(tau*i/n)+v*sin(tau*i/n)) for i in range(n)]
                        for p,size in ((a,r),(b,end if end is not None else r))],color)

def panel(name, outline, front, thickness, color, rim=None):
    # The front and back share the same UV projection.
    n = len(outline)
    pts = [(x,front(x,z)+d,z) for d in (-thickness,0) for x,z in outline]
    faces = [list(range(n)),list(range(n,n*2))]
    xs,zs = zip(*outline)
    uv = [[((x-min(xs))/(max(xs)-min(xs)), (z-min(zs))/(max(zs)-min(zs))) for x,z in outline]]*2
    for i in range(n):
        j = (i+1)%n
        faces.append([i,j,j+n,i+n])
        uv.append([(0,0),(1,0),(1,1),(0,1)])
    return mesh(name,pts,faces,[color,color]+[rim or color]*n,uv)

def surface_depth(obj):
    tree = BVHTree.FromPolygons([v.co for v in obj.data.vertices], [list(f.vertices) for f in obj.data.polygons])
    def depth(x,z):
        hit = tree.ray_cast(xyz((x,100,z)), Vector((0,1,0)))[0]
        assert hit is not None, (obj.name,x,z)
        return -100*hit.y
    return depth

def stud(name,x,y,z,r=.62):
    rod(name,(x,y-.4,z),(x,y+.55,z),r,'gold',5,r*.72)

def greave(s):
    # Shield-side knee tracks over the forward foot. Rear heel stays grounded.
    x, d = s*16, 17 if s<0 else -22
    def leg(rows):
        def centre(z):
            if z >= 46:
                return (22 if s<0 else -8)*(83-z)/37
            return d + ((22 if s<0 else -8)-d)*max(0,z-11)/35
        return [(z,w,b,s*a,centre(z)) for z,w,b,a,_ in rows]
    loft('Padded cuisse',leg([(43,5.5,5.5,16,18),(55,6,6,15,16),(69,8,8,13,9),(83,9,9,10,1)]),'mail',8)
    loft('Plate thigh',leg([(49,6.7,7.7,15.7,18),(51,7.1,8.1,15.6,18),(65,9.3,10.7,13.5,11),(70,9.4,10.6,13,9)]),
         ['gold','plate','iron'],8,caps=False)
    loft('Knee cop',leg([(39,5.8,6,16,17),(42,7.1,8,16,18),(46,7.4,8.7,16,18),(50,6.7,7.9,16,18)]),
         ['iron','ridge','plate'],8)
    loft('Greave',leg([(8,4.6,5,16,15),(13,4,4.7,16,15),(23,5,6,16,15),(33,6.3,7,16,16),(40,5.5,6,16,17),(41,5.8,6.3,16,17)]),
         ['iron','plate','plate','plate','gold'],8)
    for z, y, r in [(18, d+(5 if s<0 else 14)*.2,5.2), (36,d+(5 if s<0 else 14)*.72,6.7)]:
        loft('Leg strap',[(z-1,r,r+1,x,y),(z+.8,r+.1,r+1,x,y)],'boot',10,caps=False)
        stud('Greave pin',x,y+r+1,z)
    loft('Ankle',[(4,5,6,x,d),(12,5,5.6,x,d),(15,4.5,5,x,d)],'boot',8)
    loft('Sabatons',[(0,5.9,13,x+s*1.8,d+6),(1.8,6,13,x+s*1.8,d+6),(4.8,5.8,12.8,x+s*1.7,d+6),(8,5,7,x,d+1)],
         ['black','iron','plate'],10)
    for i in range(2):
        rod('Toe lame',(x-4+s*2,d+10+i*3,6.8-i*.6),(x+4+s*2,d+10+i*3,6.8-i*.6),.5,'ridge',4)

def torso():
    loft('Gambeson',[(68,22,16,0,-2),(76,21,15,0,-2),(94,16,12,0,-2),(116,18,11,0,0),(132,19,10,0,2),(137,9,8,0,3)],
         ['blue','mail','cloth','mail','mail'],12,
         lambda x,y,z,a:(x,y+.85*cos(7*a),z+1.4*sin(3*a)))
    breast=loft('Breastplate',[(90,16,12,0,-2),(99,17,13,0,-1),(114,22,16,0,1),(125,24,17,0,2),(132,23,14,0,3),(139,14,10,0,3)],
         ['iron','plate','plate','plate','iron'],20,
         lambda x,y,z,a:(x,y+max(0,cos(a))**15*2,z-3*max(cos(a),0)**4))
    for i in range(3):
        z = 86+i*5.1
        w = 21-i*1.3
        loft('Fauld',[(z,w,15.4-i*.7,0,-2),(z+1,w,15.4-i*.7,0,-2),(z+6,w-2,14.4-i*.7,0,-2)],
             ['ridge','iron' if i<2 else 'plate'],12,lambda x,y,z,a:(x,y,z-2*cos(2*a)),False)
    loft('Belt',[(89,21.3,15.8,0,-2),(94,20,15,0,-2)],'strap',14,
         lambda x,y,z,a:(x,y,z+x*.12),False)
    panel('Clasp',[(-4,88),(4,89),(4,94),(-4,93)],lambda x,z:14.4,1.5,'gold')
    panel('Buckle',[(-3,89),(3,90),(3,93),(-3,92)],lambda x,z:14.6,.3,'boot')
    for s in (-1,1):
        for i in range(3):
            z=71+i*5.8
            outline=[(s*x,z+h) for x,h in [(3,0),(19,-2),(22,1),(19,7),(2,7)]]
            panel('Tasset',outline,lambda x,h:21-.34*abs(x)-.38*(h-z)-i*1.6,1.4,'plate' if i!=1 else 'iron','ridge')
            stud('Pin',s*6,21-2-.76-i*1.6,z+2)
    # Blue folds, a short mantle hanging clear of the sword.
    loft('Mantle',[(51,27,4,0,-29),(53,27,4,0,-29),(90,23,4,0,-22),(116,22,4,0,-16),(132,24,4,0,-13),(139,13,5,0,-7)],
         ['hem','blue','blue','blue','blue'],32,lambda x,y,z,a:(x,y+2.1*sin(.6*x+.013*z),z+1.4*sin(3*a)+.13*x))
    loft('Mail standard',[(130,13,11,0,4),(139,12,11,0,4),(155,8,8,0,6)],'mail',12)
    loft('Gorget',[(131,18,17.3,0,5),(132.4,18,17.3,0,5),(139,12.5,13,0,5),(143.5,11.3,12,0,5)],
         ['gold','iron','ridge'],16,lambda x,y,z,a:(x,y,z-5*max(0,cos(a))**4),False)
    depth=surface_depth(breast)
    for s in (-1,1):
        for i in range(3):
            # Embossed channels follow the curved cuirass.
            points=[]
            for z in range(101,124,4):
                x = s*(2.5+i*2.4+(z-101)*(.14+i*.1))
                points.append((x,depth(x,z),z))
            for a,b in zip(points,points[1:]):
                rod('Fluting',a,b,.34,'ridge',4,.35)
        for x,z in [(12,124),(16,124),(15,102)]:
            stud('Cuirass rivet',s*x,depth(s*x,z),z,.64)
    for i in range(4):
        stud('Belt hole',-7-i*2,13.6-(i+1)*.75,90-i*.25,.47)
    rod('Scabbard',(-20,-1,93),(-34,-34,39),3.5,'strap',7,2)
    rod('Chape',(-34,-34,39),(-35,-36,36),2.1,'gold',6,.8)

def helm():
    loft('Sallet',[(144,11,12,0,5),(151,11.7,13,0,5),(160,11.8,13,0,5),(166,10.3,11.6,0,5),(171,7.4,8.4,0,5),(174,2.2,3,0,5)],
         ['iron','black','plate','plate','plate'],16,lambda x,y,z,a:(x,y-5*max(-cos(a),0)**4*max(0,(159-z)/15),z))
    loft('Comb',[(161,1.3,13,0,5),(169,1.2,10,0,5),(174,1,5,0,5),(175,.45,2,0,5)],'ridge',6)
    def visor(x,y,z,a):
        return x,y+max(0,cos(a))**7*3,z+abs(sin(a))*1.7
    face = loft('Visor',[(143,8,10,0,8),(146,10,12,0,7),(155,11.6,13.5,0,6),(156,11.7,13.6,0,6)],
         ['iron','plate','ridge'],14,visor)
    depth = surface_depth(face)
    loft('Brow',[(158.1,12,14,0,5),(159.3,12.4,14.2,0,5),(164,11.3,12,0,5)],
         ['gold','plate'],14,visor)
    for s in (-1,1):
        rod('Hinge',(10*s,5,156),(12.7*s,5,156),2,'gold',7)
        for i in range(3):
            x = s*(2.6+2.25*i)
            panel('Breather',[(x-.39,149),(x+.39,149),(x+.39,153),(x-.39,153)],lambda u,v:depth(u,v)+.16,.25,'black')

def arms(s):
    y = -s*7
    elbow = (s*31, y+4, 104)
    grip = (36,22,116) if s>0 else (-22,38,113)
    rod('Sleeve',(s*22,y,131),elbow,9,'mail',9,6.5)
    rod('Vambrace', elbow, grip, 7.1,'plate',9,4.5)
    loft('Couter',[(97,3,4,s*31,y+4),(100,7,7,s*31,y+4),(105,8,8,s*31,y+4),(111,6,6,s*30,y+3)],['iron','ridge','plate'],9)
    rod('Cuff',Vector(grip).lerp(Vector(elbow),.36),Vector(grip).lerp(Vector(elbow),.18),6.7,'iron',8,6)
    for i in range(3):
        z=114+6*i
        def flange(x,d,h,a):
            return x,d,h+2.2*s*sin(a)*-1
        loft('Pauldron',[(z,10,10,s*(29-i*2),y),(z+1,10,10,s*(29-i*2),y),(z+8,9,10,s*(27-i*2),y)],
             ['ridge','iron' if i==1 else 'plate'],10,flange,True)
    bell = loft('Shoulder bell',[(128,13,14,s*25,y),(130,13.4,14.4,s*25,y),(137,11.5,12,s*24,y),(141,6,8,s*22,y),(142,2,4,s*22,y)],
         ['gold','plate','plate','plate'],10,flange)
    depth = surface_depth(bell)
    for a in (-.45,0,.45):
        x,z = s*(25+13*sin(a)),132-2*sin(a)
        stud('Rivet',x,depth(x,z),z)
    x,d,z=grip
    loft('Gauntlet',[(z-5,4.6,4.2,x,d),(z+1,5.7,5,x,d),(z+5,4.3,4,x,d)],'glove',8)
    for i in range(4):
        h = z-3.8+i*2.4
        rod('Knuckle',(x-s*2.6,d+4.2,h),(x+s*3.5,d+4.2,h),1.36,'iron',5)
    rod('Thumb',(x-4*s,d-1,z+4),(x-3*s,d+4,z+1),2,'boot')
    return Vector(grip)

def sword(p):
    a = Vector((.19,.55,.81)).normalized()
    b = Vector((a.z,0,-a.x)).normalized()
    c = a.cross(b)
    def at(t,x=0,y=0):
        return p+t*a+x*b+y*c
    rod('Grip',at(-11),at(8),1.85,'strap',7)
    rod('Pommel',at(-14),at(-10),2.7,'gold',8,2.3)
    for sign in (-1,1):
        rod('Quillon',at(7),at(9,sign*11),1.7,'gold',6,.95)
        rod('Guard tip',at(9,sign*10),at(9,sign*11.5),1.45,'iron')
    rod('Collar',at(6),at(10),2.8,'iron')
    rings('Fullered blade',[[at(t,w*x,h) for x,h in ((-1,0),(-.69,.56),(0,.37),(.69,.56),(1,0),(0,-.68))]
                           for t,w in [(8,2.9),(22,2.7),(71,1.7),(81,.04)]],['plate','ridge','ridge'],False)

def shield(p):
    # Vertical handle on the wooden back. Face curves away towards the outer rim.
    x,d,z = p
    rod('Handle',(x,d,z-10),(x,d,z+10),1.8,'boot')
    for h in [-10,10]:
        rod('Handle bracket',(x,d,z+h),(x,d+10,z+h),2,'iron')
    def face(x,z):
        u=x+23
        return 50-.012*u*u+.22*u+.08*(z-108)
    for offset,depth,mat in [(0,3,'gold'),(1.45,.7,'lining'),(2.6,.9,'enamel')]:
        strips = []
        for i in range(-6,7):
            t=i/6
            u=-23+t*(27-offset)
            top=145-4*t*t-offset
            bottom=65+31*abs(t)**1.65+offset*1.3
            strips.append([(u,face(u,h)+offset*.51+j,h) for j,h in
                           [(0,bottom),(0,top),(-depth,top),(-depth,bottom)]])
        shield_mesh = rings('Heater shield',strips,mat,False)
        if mat == 'gold':
            shield_mesh.data.materials.append(materials['wood'])
            for i in range(12):
                shield_mesh.data.polygons[4*i+2].material_index = 1
    # Field device: an ivory pair of wings around a gold downward-pointing sword.
    for s in (-1,1):
        for i in range(3):
            a,b = 3+i,21-4*i
            h = 116-i*8
            motif=[(-23+s*u,v) for u,v in [(a,h),(b,h+11),(b-2,h+3),(a,h-6)]]
            panel('Feather',motif,lambda x,z:face(x,z)+2.8,1.2,'ivory')
        for t in (.07,.36,.65,.94):
            u=-23+24*s
            h=100+37*t
            stud('Shield rivet',u,face(u,h)+1.6,h,.86)
    panel('Sword charge',[(-25,119),(-21,119),(-21,94),(-23,86),(-25,94)],lambda x,z:face(x,z)+2,.7,'gold')
    panel('Crossguard',[(-31,119),(-23,122),(-15,119),(-15,116),(-23,118),(-31,116)],lambda x,z:face(x,z)+2.6,.8,'gold')
    panel('Lozenge',[(-23,133),(-20,128),(-23,120),(-26,128)],lambda x,z:face(x,z)+2,.7,'gold')

def build(multiplier,name):
    global joint, collection, detail
    detail = multiplier
    collection = bpy.data.collections.new(name)
    scene.collection.children.link(collection)
    joint = 'chest'
    torso()
    joint = 'head'
    helm()
    for s in [-1,1]:
        joint = 'legL' if s<0 else 'legR'
        greave(s)
        joint = 'shieldArm' if s<0 else 'swordArm'
        p = arms(s)
        if s<0:
            joint = 'shield'
            shield(p)
        else:
            joint = 'sword'
            sword(p)
    # Incline the chest toward the shield side. Both hands keep their weapons.
    for obj in collection.objects:
        for v in obj.data.vertices:
            t = 0.5 if obj["joint"] == "shield" else min(1,max(0,(v.co.z-.85)/.6))
            v.co.x -= t*.034
            v.co.y -= t*.046
        obj.data.update()
    return collection

low=build(1,'Game | inspection')
high=build(4,'Source | bevelled')
for obj in high.objects:
    bevel = obj.modifiers.new('Edge roll','BEVEL')
    bevel.width = .0018
    bevel.segments = 3
    bevel.limit_method = 'ANGLE'
    bevel.angle_limit = .58
    bevel.harden_normals = True
bpy.context.view_layer.update()
graph=bpy.context.evaluated_depsgraph_get()
def triangles(group):
    return sum(len(o.evaluated_get(graph).data.loop_triangles) for o in group.objects)
print('Triangles',triangles(low),triangles(high))

# Trace the bevelled source for contact shade via a cosine-weighted hemisphere.
points, faces = [], []
for obj in high.objects:
    geo = obj.evaluated_get(graph).data
    base = len(points)
    points.extend(v.co.copy() for v in geo.vertices)
    faces.extend([[base+i for i in f.vertices] for f in geo.polygons])
tree = BVHTree.FromPolygons(points,faces)
high.hide_render = True
high.hide_viewport = True
for obj in low.objects:
    geo = obj.data
    ao = geo.color_attributes.new(name='Occlusion',type='BYTE_COLOR',domain='POINT')
    for v in geo.vertices:
        n = v.normal.normalized()
        t = n.orthogonal().normalized()
        b = n.cross(t)
        shade = 0
        for i in range(24):
            r = ((i+.5)/24)**.5
            ray = n*(1-r*r)**.5 + (t*cos(i*2.4)+b*sin(i*2.4))*r
            hit = tree.ray_cast(v.co+n*.003,ray,.18)[3]
            if hit is not None:
                shade += (1-hit/.18)/24
        ao.data[v.index].color = (max(.26,1-.95*shade),)*3+(1,)

# Bake tileable surface relief in tangent space. Keep the maps shared across pieces.
def textures():
    size = 256
    rng = np.random.default_rng(113)
    y,x = np.indices((size,size))/size
    maps = np.ones((3,size*4,size*4,4),dtype=np.float32)
    for i,(name,(color,rough,metal)) in enumerate(palette.items()):
        grain = rng.standard_normal(x.shape)
        stain = sum(np.sin(tau*(x*k+y*j)) for k,j in [(3,2),(7,-4),(8,11),(13,-15)])/4
        wear = .055*grain + .21*stain
        height = grain*.044
        if metal > .5:
            scratches = np.maximum(0,np.cos(tau*(y*17+x*3))-.99)*np.maximum(0,stain)*32
            wear += scratches
            height -= scratches
            for _ in range(16):
                slope = rng.uniform(-1,1)
                u,v = x-rng.random(), y-rng.random()
                score = np.maximum(0,1-abs(v-u*slope)*330)*np.maximum(0,1-abs(u)*11)
                wear += .52*score
                height -= .43*score
        elif name in ('blue','hem','lining','cloth'):
            height += .06*(np.sin(92*tau*x)+np.sin(86*tau*y))
            wear += .07*np.sin(7*tau*x+.9*np.sin(2*tau*y))
        if name=='mail':
            height *= .4
            for shift in (0,.5):
                u = (x*24+shift)%1-.5
                v = (y*19+shift)%1-.5
                height += .85*np.exp(-((np.hypot(u,v*1.25)-.36)/.095)**2)
            wear += height*.55-.28
        dx,dy = np.gradient(height)
        normal = np.stack((-dy,-dx,np.ones_like(x)),axis=2)
        normal /= np.linalg.norm(normal,axis=2,keepdims=True)
        tile=maps[:,i//4*size:(i//4+1)*size,i%4*size:(i%4+1)*size,:3]
        tile[0] = np.array(materials[name].diffuse_color[:3])*(1+wear[:,:,None])
        tile[1,:,:,1] = rough-.22*wear
        tile[1,:,:,2] = metal
        tile[2] = .5+.5*normal
    for i,name in enumerate(['Albedo','ORM','Normal']):
        image = bpy.data.images.new(name,width=size*4,height=size*4,alpha=False)
        if i:
            image.colorspace_settings.name='Non-Color'
        pixels = maps[i]
        if not i:
            pixels[:,:,:3]=1.055*np.maximum(pixels[:,:,:3],0)**(1/2.4)-.055
        image.pixels.foreach_set(pixels.clip(0,1).ravel())
        image.pack()
        yield image

def surface():
    mat = bpy.data.materials.new('Guard | tempered steel')
    mat.use_nodes=True
    mat.use_backface_culling=True
    nodes=mat.node_tree.nodes
    link=mat.node_tree.links.new
    shader=nodes.get('Principled BSDF')
    albedo,orm,normal = [nodes.new('ShaderNodeTexImage') for _ in range(3)]
    for i,(node,img) in enumerate(zip([albedo,orm,normal],textures())):
        node.image=img
        node.location=(-950,350-i*360)
    split=nodes.new('ShaderNodeSeparateColor')
    split.location=(-480,-100)
    link(orm.outputs[0],split.inputs[0])
    link(split.outputs['Green'],shader.inputs['Roughness'])
    link(split.outputs['Blue'],shader.inputs['Metallic'])
    bump=nodes.new('ShaderNodeNormalMap')
    bump.location=(-480,-440)
    link(normal.outputs[0],bump.inputs[1])
    link(bump.outputs[0],shader.inputs['Normal'])
    link(albedo.outputs[0],shader.inputs['Base Color'])
    return mat

mat = surface()
assert triangles(low) <= 6000
for obj in low.objects:
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    obj.select_set(True)
bpy.context.view_layer.objects.active=low.objects[0]
# Keep an editable low mesh and a separate, denser source. Only join for export.
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'guard.blend'),compress=True)
bpy.ops.object.join()
bpy.context.object.name='Shield guard'
bpy.ops.export_scene.gltf(filepath=str(ROOT/'guard.glb'), use_selection=True,export_format='GLB',
                           export_vertex_color='ACTIVE',export_all_vertex_colors=True,export_yup=True)
