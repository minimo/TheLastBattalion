"""Bake the U3 guard study. Run Blender in background. guard.blend is read only.
Animation space is the same as the game: metres, Y up and +Z forward.
"""
from pathlib import Path
from math import sin, cos, tau, pi, radians, sqrt, exp
import bpy
from mathutils import Vector as V, Matrix as M

ROOT = Path(__file__).resolve().parents[2] / 'assets/blender/guard'
if not bpy.app.background:
    raise RuntimeError('Run in a separate Blender background process')
bpy.ops.wm.open_mainfile(filepath=str(ROOT / 'guard.blend'))
scene = bpy.context.scene
scene.render.fps = 120
bpy.context.preferences.filepaths.save_version = 0
parts = list(bpy.data.collections['Game | inspection'].objects)
to_blender = M.Rotation(pi/2, 4, 'X')
to_game = to_blender.inverted()
T = M.Translation

def rot(x=0, y=0, z=0):
    return M.Rotation(y,4,'Y') @ M.Rotation(x,4,'X') @ M.Rotation(z,4,'Z')

def around(origin, rotation):
    return T(origin) @ rotation @ T(-origin)

def smooth(t):
    t = min(1., max(0., t))
    return t*t*(3-2*t)

def pulse(t, a, b, c):
    return smooth((t-a)/(b-a)) * smooth((c-t)/(c-b))

# Motion data is sampled on this skeleton before export. Grip and hand share
# a transform, so the blade and the shield cannot slip out of a fist.
hips = V((0,.83,0))
spine = V((-.005,.95,0))
neck = V((-.032,1.39,.088))
head = V((-.034,1.46,.096))
bones = {}
def bone(name, parent, start, end):
    bones[name] = (parent, V(start), V(end))

bone('Pelvis',None,hips,spine)
scabbard=V((-.20,.93,0))
bone('Scabbard','Pelvis',scabbard,(-.35,.36,-.36))
bone('Chest','Pelvis',spine,neck)
bone('Neck','Chest',neck,head)
bone('Helm','Neck',head,(-.034,1.75,.096))
bone('Mantle','Chest',(-.03,1.34,-.09),(-.02,1.14,-.16))
bone('Fold','Mantle',(-.02,1.14,-.16),(0,.90,-.22))
bone('Hem','Fold',(0,.90,-.22),(0,.51,-.29))
cloth = {name:[] for name in ('Mantle','Fold','Hem')}
sides = [(-1,'L'),(1,'R')]
for s, side in sides:
    hip = V((.10*s,.83,0))
    knee = V((.16*s,.46,.22 if s<0 else -.08))
    ankle = V((.16*s,.11,.17 if s<0 else -.22))
    shoulder = V((.22*s-.026,1.31,-.07*s+.035))
    elbow = V((.31*s-.011,1.04,.055-.07*s))
    grip = V((-.237,1.13,.403) if s<0 else (.3424,1.16,.2438))
    bone('Thigh'+side,'Pelvis',hip,knee)
    bone('Shin'+side,'Thigh'+side,knee,ankle)
    bone('Boot'+side,'Shin'+side,ankle,ankle+V((0,-.06,.15)))
    bone('Arm'+side,'Chest',shoulder,elbow)
    bone('Forearm'+side,'Arm'+side,elbow,grip)
    bone('Hand'+side,'Forearm'+side,grip,grip+V((0,0,.08)))

bpy.ops.object.select_all(action='DESELECT')
bpy.ops.object.armature_add(enter_editmode=True)
rig = bpy.context.object
rig.name = 'ShieldGuard'
edit = rig.data.edit_bones
edit.remove(edit[0])
for name,(parent,a,b) in bones.items():
    node = edit.new(name)
    node.head, node.tail = to_blender @ a, to_blender @ b
    if parent:
        node.parent = edit[parent]
bpy.ops.object.mode_set(mode='OBJECT')
rig.show_in_front = True
rig.data.display_type = 'STICK'
rest = {b.name:b.matrix_local.copy() for b in rig.data.bones}

def weights(obj, y):
    key = obj['joint']
    label = obj.name.split('.')[0]
    if key=='chest':
        if label in ('Scabbard','Chape'):
            return 'Scabbard',None,0
        if label=='Mantle':
            if y>1.25:
                return 'Chest',None,0
            return ('Mantle' if y>1.03 else 'Fold' if y>.70 else 'Hem'),None,0
        if label=='Mail standard':
            return 'Chest','Neck',smooth((y-1.32)/.12)
        if label in ('Belt','Buckle','Belt hole','Clasp','Fauld','Tasset','Pin'):
            return 'Pelvis',None,0
        return 'Pelvis','Chest',smooth((y-.89)/.14)
    if key=='head':
        return 'Helm',None,0
    if key.startswith('leg'):
        side=key[-1]
        if label in ('Ankle','Sabatons','Toe lame'):
            return 'Boot'+side,None,0
        if label=='Knee cop':
            return 'Shin'+side,'Thigh'+side,.45
        return 'Shin'+side,'Thigh'+side,smooth((y-.42)/.08)
    side = 'L' if key in ('shield','shieldArm') else 'R'
    if key in ('shield','sword') or label in ('Gauntlet','Thumb','Knuckle'):
        return 'Hand'+side,None,0
    if label in ('Cuff','Vambrace'):
        return 'Forearm'+side,None,0
    if label=='Couter':
        return 'Arm'+side,'Forearm'+side,.5
    if label in ('Shoulder bell','Rivet'):
        return 'Arm'+side,'Chest',.42
    return 'Arm'+side,None,0

for part in parts:
    for v in part.data.vertices:
        a,b,w = weights(part,v.co.z)
        # Fit the wearable pieces to the rest skeleton before skinning.
        # Blender local -Y is forward. The sword and shield stay untouched.
        if a=='Helm':
            v.co.x=-.034+.94*(v.co.x+.034)
        elif a.startswith('Shin'):
            axis=-.16 if a=='ShinL' else .16
            calf=max(0,1-abs(v.co.z-.31)/.19)
            v.co.x+=(v.co.x-axis)*(.04+.12*calf)
            v.co.y+=.009*calf
        elif part.name.split('.')[0]=='Knuckle':
            grip=bones[a][1]
            u=(v.co.x-grip.x)*(-25 if a=='HandL' else 25)
            v.co.y-=.006-.012*u*u+.11*(v.co.z-grip.y)
            v.co.z+=.005*u
        if a in cloth:
            cloth[a].append(to_game @ v.co)
        for name,weight in ((a,1-w),(b,w)):
            if weight>0:
                group = part.vertex_groups.get(name) or part.vertex_groups.new(name=name)
                group.add([v.index],weight,'REPLACE')
    part.select_set(True)
rig.select_set(False)
bpy.context.view_layer.objects.active = parts[0]
bpy.ops.object.join()
body = bpy.context.object
body.name = 'Guard armour'
body.parent = rig
body.modifiers.new('Skeleton','ARMATURE').object = rig
assert all(abs(sum(g.weight for g in v.groups)-1)<.0001 for v in body.data.vertices)

# A planted sole moves backward at exactly the rate of travel. The returning
# foot follows a cubic with matching endpoint velocities and toe clearance.
def stride(t,side,run,slope):
    length, stance, lift = (1.95,.36,.245) if run else (1.24,.60,.145)
    p=(t+(0 if side=='L' else .5))%1
    u=max(0,(p-stance)/(1-stance))
    z=length*(stance/2-p+smooth(u))
    height=lift*sin(pi*u)**2
    roll=sin(tau*u)*sin(pi*u)*(.53 if run else .29)
    angle=rot(-slope+roll)
    x=(-1 if side=='L' else 1)*(.093 if run else .113)
    return rot(-slope) @ V((x,.11+height,z)), angle

def leg(m,side,goal,angle):
    _,hip,knee=bones['Thigh'+side]
    ankle=bones['Boot'+side][1]
    h=m['Pelvis'] @ hip
    axis=goal-h
    d=axis.length
    axis.normalize()
    a,b=(hip-knee).length,(knee-ankle).length
    assert abs(a-b)<d<=a+b+.00001, (side,d,a+b)
    along=(a*a+d*d-b*b)/(2*d)
    pole=V((-.13 if side=='L' else .13,0,1))
    bend=(pole-axis*axis.dot(pole)).normalized()
    k=h+axis*along+bend*sqrt(max(0,a*a-along*along))
    for name,x,y in [('Thigh',h,k),('Shin',k,goal)]:
        _,start,end=bones[name+side]
        q=(end-start).rotation_difference(y-x)
        m[name+side]=T(x) @ q.to_matrix().to_4x4() @ T(-start)
    m['Boot'+side]=T(goal) @ angle @ T(-ankle)

def reach_limit(side, goal, pelvis, shift, margin):
    _,hip,knee=bones['Thigh'+side]
    ankle=bones['Boot'+side][1]
    delta=goal-(hips+pelvis @ (hip-hips)+shift)
    reach=(hip-knee).length+(knee-ankle).length-margin
    return delta.y+shift.y+sqrt(max(0,reach**2-delta.x**2-delta.z**2))

def gait_heights(run, slope, frames):
    # Plan the whole cycle before solving knees. Clamping the pelvis at
    # individual frames made the helmet and shield snap at full extension.
    heights, limits = [], []
    for i in range(frames):
        t=i/frames
        wave=cos(t*tau)
        pelvis=rot(0,.065*wave,.028*wave)
        shift=V((-.027*sin(t*tau),0,0))
        heights.append(-.078+.030*cos(2*tau*(t-.43)) if run else -.038-.021*cos(2*tau*(t-.05)))
        limits.append(min(reach_limit(side, stride(t,side,run,slope)[0], pelvis, shift, .014)
                          for _,side in sides))
    # Spread each required dip across neighbouring frames, including the
    # loop boundary. Each pass clears at least one constraint permanently.
    for _ in range(frames):
        drop,peak=max((h-limit,i) for i,(h,limit) in enumerate(zip(heights,limits)))
        if drop < 1e-6:
            break
        for i in range(frames):
            heights[i]-=drop*exp(-6*sin(pi*(i-peak)/frames)**2)
    return heights

def pose(kind,t,slope,rise):
    move=kind in ('Walk','Run')
    run=kind=='Run'
    wave=cos(t*tau) if move else 0
    breath=sin(t*tau) if kind=='Idle' else 0
    # Strike contacts at .20 s and recovers during the .45 s game clock.
    wind=pulse(t,0,6/39,12/39) if kind=='Strike' else 0
    hit=pulse(t,6/39,12/39,27/39) if kind=='Strike' else 0
    follow=pulse(t,12/39,18/39,1) if kind=='Strike' else 0
    brace=pulse(t,0,.32,.96) if kind=='Block' else 0
    recoil=pulse(t,0,.23,1) if kind=='Hit' else 0
    down=smooth(t/.64) if kind=='Fall' else 0
    fall=smooth((t-.28)/.68) if kind=='Fall' else 0
    turn=.065*wave+.16*wind-.16*hit-.18*follow+.09*recoil
    shift=V((-.027*sin(t*tau) if move else -.024*brace,
             rise-.038*hit-.06*brace-.028*recoil-.50*down-.087*fall,
             .083*hit+.045*follow-.055*wind-.055*recoil-.21*down-.09*fall))
    pelvis=rot(-.78*fall,turn,.028*wave)
    targets={}
    for s,side in sides:
        if move:
            targets[side]=stride(t,side,run,slope)
        else:
            foot=bones['Boot'+side][1].copy()
            if side=='L':
                if kind=='Strike':
                    # Move the leading foot only while it is in the air.
                    foot.z += .11*(smooth((t-.04)/.23)-smooth((t-.55)/.37))
                    foot.y += .048*pulse(t,.04,.16,.27)+.044*pulse(t,.55,.73,.92)
            roll=fall*(1.04 if s<0 else .56)
            foot.z += down*(.12 if s<0 else .27)+fall*(.08 if s<0 else .03)
            foot.y += .11*(cos(roll)-1)+.07*sin(roll)
            targets[side]=foot,rot(-roll,.19*s*fall)
            shift.y=min(shift.y,reach_limit(side,foot,pelvis,shift,.004))
    m={'Pelvis':T(shift) @ around(hips,pelvis)}
    for s,side in sides:
        leg(m,side,*targets[side])
    lean=(.18 if run else .045 if move else 0)+.014*breath+.105*hit+.08*brace-.28*recoil-1.20*fall
    twist=-.15*wave+.26*wind-.27*hit-.28*follow+.19*recoil
    # The weapon first connects at frame 12. Let the elbow and shoulder
    # absorb its momentum before returning to guard. Cloth follows later.
    stop=pulse(t,12/39,16/39,25/39) if kind=='Strike' else 0
    swing=sin(t*tau-.8) if move else stop
    m['Scabbard']=m['Pelvis'] @ around(scabbard,rot(.59*down+.84*fall+.085*swing,0,-.23*down))
    m['Chest']=m['Pelvis'] @ around(spine,rot(lean,twist,-.10*recoil+.10*down))
    m['Neck']=m['Chest'] @ around(neck,rot(-.30*lean*(1-fall),-.35*(twist+turn)))
    m['Helm']=m['Neck'] @ around(head,rot(.02*breath+.105*brace-.12*recoil+.16*down-.065*fall,-.43*(twist+turn)))
    # Fold each row of cloth against the ground, keeping it behind the torso.
    drape=.025+.095*wave**2+.12*hit+.015*breath+.24*recoil
    for layer,part in enumerate(cloth):
        anchor=bones['Mantle'][1]
        local=rot(drape*(layer+1)/3 + .5*down*(1-fall),-.34*twist*(layer+1),0)
        strength=(layer+1)/3
        ripple=sin(2*t*tau-strength*1.7) if move else stop
        lift=.095 if run else .035 if move else 0
        local=local @ rot(strength*(lift+.046*ripple),0,.067*strength*swing)
        m[part]=m['Chest'] @ around(anchor,local)
        if kind=='Fall':
            gap=min((m[part] @ v).y for v in cloth[part])
            m[part].translation.y+=max(0,.007-gap)
    for s,side in sides:
        _,shoulder,elbow=bones['Arm'+side]
        grip=bones['Hand'+side][1]
        if s>0:
            upper=(.39 if run else .24)*-wave+.30*wind-.88*hit-.59*follow+.36*recoil-.14*brace+.37*fall
            fore=-.10*wave-.70*wind+.19*hit+.71*follow+.10*recoil+.26*brace+.97*fall
            hand=.055*wave-.87*wind+.88*hit+1.41*follow-.16*brace+.82*fall
            upper-=.054*stop
            fore-=.095*stop
            hand-=.14*stop
            lateral=.29*wind+.20*hit+.15*recoil+.70*down
            yaw=-.16*follow+.12*wind+.08*hit
        else:
            upper=.12*wave-.49*brace+.20*recoil-.12*hit+.25*fall
            fore=.06*wave-.10*brace+.16*recoil+.56*fall
            hand=.03*wave-.13*brace+.17*recoil+.19*fall
            lateral=-.26*hit-.28*follow-.13*brace-.43*down
            yaw=-.17*brace-.11*wind
            if move:
                # Keep the leading knee behind the rim as the pelvis lowers.
                upper -= .28 if run else .09
                fore -= .14 if run else .04
                hand -= .35 if run else .11
        base=m['Chest']
        def settle(direction, original, target):
            # Let the arm unfold sideways as the torso rolls onto its back.
            blend=smooth((t-.42)/.50) if kind=='Fall' else 0
            if blend:
                q=original.to_quaternion()
                reach=direction.rotation_difference(V(target))
                original=q.slerp(reach,blend).to_matrix().to_4x4()
            return original
        arm=settle(elbow-shoulder,base.to_3x3().to_4x4() @ rot(upper,0,lateral),
                   (.185*s,-.097 if s<0 else -.028,.205))
        m['Arm'+side]=T(base @ shoulder) @ arm @ T(-shoulder)
        e=m['Arm'+side] @ elbow
        forearm=settle(grip-elbow,base.to_3x3().to_4x4() @ rot(fore,yaw,lateral*.48),
                       (.235*s,-.066 if s<0 else .017,.14))
        m['Forearm'+side]=T(e) @ forearm @ T(-elbow)
        palm=m['Forearm'+side] @ grip
        wrist=base.to_3x3().to_4x4() @ rot(hand,yaw,lateral*.6)
        if kind=='Fall':
            end=rot(-1.39,-.6,0) if s<0 else rot(1.07,.49,0)
            q=wrist.to_quaternion().slerp(end.to_quaternion(),smooth((t-.48)/.48))
            wrist=q.to_matrix().to_4x4()
        m['Hand'+side]=T(palm) @ wrist @ T(-grip)
    return m

# All translations are expressed relative to the stationary game entity.
# Bake local bone channels so the same file works without constraints in Three.js.
clips = {'Idle':150,'Walk':60,'Run':31,'Strike':39,'Block':63,'Hit':33,'Fall':75}
for motion in ('Walk','Run'):
    for grade in ('Up','Down'):
        clips[motion+grade]=clips[motion]
rig.animation_data_create()
rig.animation_data.use_nla = True
scene.frame_start=0
scene.frame_end=max(clips.values())*2
for clip,frames in clips.items():
    kind=clip.removesuffix('Up').removesuffix('Down')
    slope=radians(10 if clip.endswith('Up') else -10 if clip.endswith('Down') else 0)
    frames *= 2
    heights=gait_heights(kind=='Run',slope,frames) if kind in ('Walk','Run') else None
    action=bpy.data.actions.new(clip)
    rig.animation_data.action=action
    previous={}
    for frame in range(frames+1):
        m=pose(kind,frame/frames,slope,heights[frame%frames] if heights else 0)
        for name, (parent,_,_) in bones.items():
            local=(m[parent].inverted() @ m[name]) if parent else m[name]
            basis=rest[name].inverted() @ to_blender @ local @ to_game @ rest[name]
            bone_pose=rig.pose.bones[name]
            q=basis.to_quaternion()
            if name in previous and q.dot(previous[name])<0:
                q.negate()
            previous[name]=q
            bone_pose.rotation_quaternion=q
            bone_pose.keyframe_insert('rotation_quaternion',frame=frame,group=name)
            if not parent or name in cloth:
                bone_pose.location=basis.translation
                bone_pose.keyframe_insert('location',frame=frame,group=name)
            else:
                assert basis.translation.length<.0001, (clip,frame,name,basis.translation)
    track=rig.animation_data.nla_tracks.new()
    track.name=clip
    track.strips.new(clip,0,action)
    track.mute=True
    rig.animation_data.action=None

scene.timeline_markers.new('Strike contact',frame=24)
rig.animation_data.nla_tracks['Idle'].mute=False
scene.frame_set(0)
rig.select_set(True)
body.select_set(True)
bpy.context.view_layer.objects.active=rig
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'guard-motion.blend'),compress=True)
for track in rig.animation_data.nla_tracks:
    track.mute=False
bpy.ops.export_scene.gltf(filepath=str(ROOT/'guard-motion.glb'), use_selection=True,
    export_format='GLB',export_vertex_color='ACTIVE',export_all_vertex_colors=True,
    export_animation_mode='NLA_TRACKS',export_frame_range=False,export_force_sampling=True,
    export_yup=True,export_skins=True,export_animations=True)
print(len(bones),'bones',len(clips),'clips')
