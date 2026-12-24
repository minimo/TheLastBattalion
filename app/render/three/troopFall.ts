import { DataUtils, Euler, Matrix4, Quaternion, Vector3 } from 'three'
import type { Soldier } from '../../types/game'
import { bend, segment } from './troopJoints'
import { B, point as v, troops, type TroopRig } from './troopRig'

// The first pose comes from the rig. The seven following poses describe
// the hit, failed step, buckle, first contact, impact, recoil and rest.
const times = [0, 0.13, 0.29, 0.45, 0.6, 0.74, 0.84, 1]
const keys = times.length - 1
export const fallRate = (offset: number) => 1 + offset * 0.16
export const fallRows = 3 * keys // the guard already has a backward clip
export const fallDuration = (mounted: boolean) => (mounted ? 1.34 : 1.18)
type Sample = { row: number; incline: number; blend: number }
type GuardFall = { Fall: { start: number; frames: number }; Falls: { start: number } }

// Keep the original texture dimensions. Supply and scout rigs never
// strike (64–79), block or build (120–135). Scouts also never deliver or
// make a short strike (104–119). Use those 160 unplayed rows for the
// reaction and buckle, leaving four landing keys per direction in 80–95.
// Twelve more keys per rig for bringing weapons to guard. Including the
// contact rows, the texture still fits the 2048-row instance attribute.
export const troopStride = 156
const spare: number[] = []
export const poseOwners = new Uint8Array(troopStride * troops.length)
for (const r of troops) {
    const start = r.id * troopStride
    poseOwners.fill(r.id, start, start + troopStride)
    if (!r.pack && r.type !== 'scout') continue
    for (let i = 64; i < 80; i++) spare.push(start + i)
    for (let i = r.pack ? 120 : 104; i < 136; i++) spare.push(start + i)
}
const early = keys - 4
if (spare.length < troops.length * 4 * early) throw Error('Insufficient fall pose storage')
for (const r of troops) for (let i = 0; i < 4 * early; i++) poseOwners[spare[r.id * 4 * early + i]!] = r.id

function keyRow(start: number, direction: number, key: number, guard?: GuardFall) {
    if (guard) return key === 0 ? guard.Fall.start : guard.Falls.start + (direction - 1) * keys + key - 1
    if (key === 0) return start
    if (key <= early) return spare[((start / troopStride) * 4 + direction) * early + key - 1]!
    return start + 80 + direction * 4 + key - early - 1
}

export function sampleFall(
    out: Sample,
    s: Soldier,
    time: number,
    start: number,
    mounted: boolean,
    offset: number,
    guard?: GuardFall,
) {
    const hit = s.impact?.time === s.deathTime ? s.impact : undefined
    const side = hit?.side ?? 0,
        front = hit?.front ?? 0
    const direction = Math.abs(side) > Math.abs(front) ? (side > 0 ? 2 : 3) : front < 0 ? 1 : 0
    const duration = guard ? guard.Fall.frames / 60 : fallDuration(mounted)
    const phase = Math.min(1, Math.max(0, ((time - s.deathTime) * fallRate(offset)) / duration))
    if (guard && direction === 0) {
        out.row = guard.Fall.start + Math.round(phase * guard.Fall.frames)
        return
    }
    let key = 0
    while (key < keys && phase >= times[key + 1]!) key++
    out.row = keyRow(start, direction, key, guard)
    if (key < keys) {
        out.incline = keyRow(start, direction, key + 1, guard)
        out.blend = Math.fround((phase - times[key]!) / (times[key + 1]! - times[key]!))
    }
}

// All targets below are in the rig's rest-space centimetres. Only the
// final bake converts translations to metres, including for the guard.
const turn = (x: number, y = 0, z = 0) => new Matrix4().makeRotationFromEuler(new Euler(x, y, z, 'YXZ'))
function place(from: Vector3, to: Vector3, rotation: Matrix4) {
    return rotation.setPosition(to.clone().sub(from.clone().applyMatrix4(rotation)))
}
const pivot = (p: Vector3, x: number, y = 0, z = 0) => place(p, p, turn(x, y, z))
const at = (p: Vector3, m: Matrix4) => p.clone().applyMatrix4(m)
const curve = (t: number, a: number, b: number) => {
    const x = Math.max(0, Math.min(1, (t - a) / (b - a)))
    return x * x * (3 - 2 * x)
}

// Solve the chain from the moving shoulder/hip to a world-space grip/boot.
// Rotate an elbow or knee out of the floor about the line between its ends;
// translating just the joint vertically would change both limb lengths.
function limb(
    pose: Matrix4[],
    bone: number,
    a: Vector3,
    b: Vector3,
    c: Vector3,
    root: Vector3,
    end: Vector3,
    pole: Vector3,
    orientation: Matrix4,
) {
    const axis = end.clone().sub(root)
    const reach = a.distanceTo(b) + b.distanceTo(c)
    if (axis.length() > reach) end.copy(root).addScaledVector(axis.normalize(), reach)
    const mid = bend(a, b, c, root, end, pole)
    if (mid.y < 7) {
        axis.subVectors(end, root).normalize()
        const center = root.clone().addScaledVector(axis, mid.clone().sub(root).dot(axis))
        const radius = mid.distanceTo(center)
        const across = v(-axis.z, 0, axis.x)
        if (across.lengthSq() > 1e-6) {
            across.normalize()
            const up = across.clone().cross(axis)
            const lift = Math.max(-radius, Math.min(radius, (7 - center.y) / up.y))
            const width = Math.sqrt(Math.max(0, radius * radius - lift * lift))
            const sign = across.dot(mid.clone().sub(center)) < 0 ? -1 : 1
            mid.copy(center)
                .addScaledVector(up, lift)
                .addScaledVector(across, sign * width)
        }
    }
    pose[bone] = segment(a, b, root, mid)
    pose[bone + 1] = segment(b, c, mid, end)
    pose[bone + 2] = place(c, end, orientation)
}

function footFall(pose: Matrix4[], r: TroopRig | undefined, d: number, k: number) {
    const side = d === 2 ? 1 : d === 3 ? -1 : 0
    const forward = d === 1
    const t = times[k]!
    const down = curve(t, 0.13, 0.74)
    const settle = curve(t, 0.74, 1)
    const hit = [0, 1, 0.44, 0, 0, 0, 0, 0][k]!
    const hips = r ? 88 : 83
    // Backward hits sit onto the pelvis. Forward hits land on a knee and
    // reach out. A lateral hit unloads one foot and folds the near hip.
    const height = side
        ? [hips, hips - 4, hips - 19, hips - 43, 34, 30, 34, 31]
        : forward
          ? [hips, hips - 5, hips - 20, hips - 39, 35, 23, 29, 25]
          : [hips, hips - 4, hips - 24, hips - 46, 39, 25, 29, 25]
    const clearance = r?.pack && !forward && !side ? 14 : r?.human === false ? (side ? 5 : forward ? 10 : 2) : 0
    const y = height[k]! + clearance * curve(t, 0.45, 0.74)
    const drift = side
        ? [0, 3, 11, 24, 40, 50, 51, 52]
        : forward
          ? [0, 4, 16, 30, 44, 51, 53, 54]
          : [0, 4, 14, 26, 37, 44, 48, 50]
    const x = side ? -side * drift[k]! : Math.sin(t * Math.PI) * (forward ? 8 : -7)
    const z = side ? 12 * down : (forward ? 1 : -1) * drift[k]!
    const pitch = side
        ? [0, -0.12, 0.16, 0.36, 0.29, 0.12, 0.18, 0.12]
        : forward
          ? [0, 0.28, 0.14, 0.45, 0.87, 1.57, 1.41, 1.56]
          : [0, -0.25, 0.04, 0.08, -1.03, -1.54, -1.38, -1.57]
    const roll = side * [0, 0.22, 0.12, 0.28, 0.76, 1.57, 1.42, 1.56][k]!
    const twist = (side || 1) * (0.22 * hit + 0.34 * Math.sin(Math.PI * t) + 0.09 * down)
    const origin = v(0, hips, 0),
        center = v(x, y, z)
    const rotation = turn(pitch[k]!, twist, roll + (side ? 0 : 0.09 * hit))
    const chest = place(origin, center, rotation)
    const pelvis = place(origin, center, turn(pitch[k]! * 0.52, twist * 0.4, roll * 0.72))
    if (r) {
        pose[B.chest] = chest
        if (r.pack) pose[B.parcel] = chest
    } else {
        pose[0] = pelvis
        pose[1] = pelvis.clone().multiply(pivot(v(-20, 93, 9), 0.54 * down, 0, (side === 1 ? 0.36 : -0.35) * down))
        // The guard has a separate pelvis. Maintain the spine attachment.
        const spine = v(-0.5, 95, 0)
        place(spine, at(spine, pelvis), chest.setPosition(0, 0, 0))
        pose[2] = chest
        for (let i = 5; i < 8; i++)
            pose[i] = chest.clone().multiply(pivot(v(-3, 134, -9), 0.13 * (i - 4) * Math.sin(t * Math.PI), 0, 0))
    }
    const neck = r?.neck ?? v(-3.2, 139, 8.8)
    const head = chest
        .clone()
        .multiply(
            pivot(
                neck,
                -0.22 * hit + 0.35 * Math.sin(t * Math.PI) - (forward || side ? 0.08 : r?.pack ? 0.95 : 0.6) * settle,
                (side ? -0.36 * side : forward ? 0.92 : 0.33) * down,
                side * (0.48 * down - 0.18 * hit),
            ),
        )
    if (r) pose[B.head] = head
    else pose[3] = pose[4] = head
    for (let i = 0; i < 2; i++) {
        const sign = i ? 1 : -1,
            top = side === sign
        const { hip, knee, ankle } = r?.legs[i] ?? {
            hip: v(sign * 10, 83, 0),
            knee: v(sign * 16, 46, i ? -8 : 17),
            ankle: v(sign * 16, 11, i ? -22 : 17),
        }
        const root = at(hip, r ? chest : pelvis)
        const lead = side ? top : forward ? !i : !!i
        const release = curve(t, lead ? 0.29 : 0.45, 0.84)
        const goal = side
            ? v(side * (top ? 12 : 22), 14, top ? 40 : 0)
            : forward
              ? v(sign * (i ? 25 : 34), i ? 22 : 23, i ? -24 : -11)
              : v(sign * (i ? 23 : 35), i ? 10 : 12, i ? 12 : 34)
        const foot = ankle.clone().lerp(goal, release)
        if (lead) foot.y += 9 * Math.sin(Math.PI * release)
        const pole = v(0.16 * sign, 0, 1)
        if (forward) pole.lerp(v(sign * 0.85, -0.74, 0.05), curve(t, 0.29, 0.74))
        if (side) pole.lerp(v(0, top ? 0.1 : -0.2, 1), down)
        if (!side && !forward) pole.lerp(v(sign * 0.6, 1, 0), down)
        const boot = turn((side ? 0.36 : forward ? 1.1 : -1.15) * release, sign * 0.29 * release, side * 1.18 * release)
        limb(pose, (r ? B.hip : 14) + i * 3, hip, knee, ankle, root, foot, pole, boot)
    }
    return chest
}

// The saddle stays attached while the legs give way. Head-on blows fold
// the forequarters first, blows from behind drop the haunches first.
function mountedFall(pose: Matrix4[], r: TroopRig, d: number, k: number) {
    const t = times[k]!,
        side = d === 0 || d === 2 ? 1 : -1
    const axial = d === 0 ? 1 : d === 1 ? -1 : 0
    const sag = curve(t, 0.13, 0.74),
        flank = curve(t, 0.36, 0.84)
    const pitch = axial * [0, -0.08, 0.22, 0.32, 0.17, 0.04, -0.03, 0][k]!
    const roll =
        side * (axial ? [0, 0.05, 0.09, 0.18, 0.61, 1.23, 1.57, 1.53] : [0, 0.16, 0.24, 0.46, 0.93, 1.41, 1.57, 1.54])[k]!
    const center = v(-side * (axial ? 59 : 69) * sag, [0, 111, 91, 73, 66, 59, 49, 50][k]!, axial * 19 * sag)
    const mount = place(v(0, 115, 0), center, turn(pitch, side * 0.1 * sag, roll))
    pose[B.mount] = mount
    for (let j = B.hip; j < B.arrow; j++) pose[j] = mount
    pose[B.muzzle] = mount
        .clone()
        .multiply(
            pivot(
                r.wolf ? v(0, 151, 90) : v(0, 180, 80),
                [0, -0.22, 0.23, 0.43, 0.54, 0.41, 0.22, 0.29][k]!,
                side * 0.26 * flank,
                side * 0.24 * sag,
            ),
        )
    pose[B.tail] = mount
        .clone()
        .multiply(
            pivot(v(0, 127, -72), (0.37 - axial * 0.46) * Math.sin(t * Math.PI), 0.28 * side * Math.sin(t * Math.PI * 2)),
        )
    for (const [i, { hip, joint, foot }] of r.limbs.entries()) {
        const fore = i < 2 ? 1 : -1,
            sign = i % 2 ? 1 : -1
        const first = axial ? axial === fore : sign === -side
        const release = curve(t, first ? 0.18 : 0.37, 0.84)
        const target = foot
            .clone()
            .lerp(
                v(side * (first ? 30 : 15), sign === side ? 46 : 11, hip.z + fore * (first ? -21 : 23) + sign * 10),
                release,
            )
        const bendSide = fore > 0 ? -1 : 1
        const pole = v(sign * 0.12, 0, bendSide).lerp(v(side * 0.38, sign === side ? 0.3 : -0.16, bendSide), flank)
        limb(
            pose,
            B.limb + i * 3,
            hip,
            joint,
            foot,
            at(hip, mount),
            target,
            pole,
            turn(fore * 0.81 * release, 0, side * 1.36 * release),
        )
    }
    const fold = [0, -0.23, 0.33, 0.74, 0.59, 0.36, 0.66, 0.54][k]!
    const chest = mount
        .clone()
        .multiply(pivot(v(0, 154, 0), fold, 0.19 * side * sag, -side * 0.27 * Math.sin(t * Math.PI) + side * 0.25 * flank))
    pose[B.chest] = chest
    pose[B.head] = chest.clone().multiply(pivot(r.neck, 0.29 * sag - 0.2 * Math.sin(t * Math.PI * 3), 0.22 * side * sag))
    return chest
}

// Place each elbow relative to its shoulder before lowering the hand.
// Pulling the grip to a fixed point could lever the elbow above the
// shoulder and behind the head, especially on the engineer's hammer arm.
function arms(pose: Matrix4[], r: TroopRig | undefined, chest: Matrix4, d: number, k: number, source: Matrix4[]) {
    const t = times[k]!
    const side = d === 2 ? 1 : d === 3 ? -1 : r?.rider ? (d === 0 ? 1 : -1) : 0
    const back = !side && d === 0
    const recoil = Math.sin(Math.PI * curve(t, 0, 0.34))
    const bounce = Math.sin(Math.PI * curve(t, 0.74, 1))
    for (let i = 0; i < 2; i++) {
        const sign = i ? 1 : -1
        const bone = (r ? B.left : 8) + i * 3
        const { shoulder, elbow, hand } = r?.arms[i] ?? {
            shoulder: v(sign * 22 - 2.6, 131, -7 * sign + 3.5),
            elbow: v(31 * sign - 1.1, 104, 5.5 - 7 * sign),
            hand: i ? v(34.24, 116, 24.38) : v(-23.7, 113, 40.3),
        }
        const root = at(shoulder, chest)
        const shield = !i && (!r || r.pike || r.type === 'infantry')
        const bow = !i && r?.bow
        const shaft = !!i && (r?.pike || r?.type === 'cavalry')
        const staff = !!i && r?.pack
        const weapon = !!i && !r?.bow && r?.type !== 'scout'
        const top = sign === side
        const reach = curve(t, top ? 0.32 : 0.16, top ? 0.84 : 0.74)
        // On the back let both elbows sink beside the ribs and the hands
        // trail towards the hips. In a roll the lower arm clears the torso.
        const upper = v(sign, 0, -0.32)
        const lower = v(sign * 0.18, 0, 1)
        if (back) {
            upper.z = i ? 0.48 : 0.72
            if (shield || bow) lower.set(-1, 0, 0.38)
            else lower.x = sign * (i ? 0.42 : 0.24)
        } else if (side) {
            upper.set(top ? sign : sign * 0.62, 0, top ? 0.56 : 1)
            lower.x = top ? sign * 0.18 : -sign * 0.39
        }
        // Grip heights at rim contact, in bind centimetres. The round shield
        // has a larger radius than the turned long shield's half width.
        const rim = r?.type === 'infantry' ? 27 : 22
        const elbowY = shield ? (back ? 13 : top ? 32 : rim - 5) : top ? Math.max(29, root.y - 21) : 10
        const clearance = !r ? 16 : shaft ? 12 : 9
        const handY = shield ? (back ? rim - 2 : rim) : Math.max(clearance, top ? elbowY - 21 : 0)

        function swing(start: Vector3, bind: Vector3, direction: Vector3, height: number, joint: 0 | 1) {
            const length = bind.length()
            const initial = bind
                .clone()
                .transformDirection(source[bone + joint]!)
                .transformDirection(chest)
            initial.x += sign * 0.42 * recoil
            initial.y += joint * (i ? 0.42 : 0.28) * recoil
            const aim = initial.normalize().lerp(direction.clone().normalize(), reach)
            if (back && joint === 0) aim.x += sign * 0.45 * Math.sin(Math.PI * reach)
            aim.normalize()
            // Reserve some horizontal reach even when the shoulder is high.
            const dy = Math.max(-0.88 * length, Math.min(0.88 * length, height - start.y))
            const rise = Math.max(8 - start.y, aim.y * length * (1 - reach) + dy * reach)
            return aim
                .setY(0)
                .setLength(Math.sqrt(Math.max(0, length * length - rise * rise)))
                .setY(rise)
                .add(start)
        }
        const mid = swing(root, elbow.clone().sub(shoulder), upper, elbowY + 3 * bounce, 0)
        const end = swing(mid, hand.clone().sub(elbow), lower, handY + 5 * bounce, 1)
        pose[bone] = segment(shoulder, elbow, root, mid)
        pose[bone + 1] = segment(elbow, hand, mid, end)
        const wrist = pose[bone + 1]!.clone().setPosition(0, 0, 0)
        if (shield || bow || weapon) {
            // Lay the weapon flat without using its weight to push the elbow up.
            const yaw = Math.atan2(lower.x, lower.z)
            const rest = shaft
                ? turn(0, side ? side * 0.44 : 0.14, -1.34).multiply(turn(Math.atan(r!.rider ? 0.1 : 0.23)))
                : staff
                  ? turn(0, -0.2, Math.PI / 2)
                  : shield
                    ? turn(back ? -0.57 : -0.45, yaw - 0.32, -Math.PI / 2)
                    : turn(0, yaw, -Math.PI / 2)
            const q = new Quaternion().setFromRotationMatrix(source[bone + 2]!)
            q.slerp(
                new Quaternion().setFromRotationMatrix(rest),
                curve(t, 0.13, staff ? 0.45 : shield || bow ? 0.54 : shaft ? 0.6 : 0.74),
            )
            wrist.makeRotationFromQuaternion(q)
        }
        pose[bone + 2] = place(hand, end, wrist)
        if (bow) {
            // The drawing hand lets go. Carry both string segments with
            // the stave and keep the hidden arrow collapsed.
            const delta = pose[bone + 2]!.clone().multiply(source[bone + 2]!.clone().invert())
            for (const j of [B.arrow, B.string, B.string + 1]) pose[j] = delta.clone().multiply(source[j]!)
        }
    }
}

// Build all matrices once. Playback only selects two rows and a blend
// weight; no joint solving or allocation is needed on the battlefield.
export function bakeFalls(data: Uint16Array, bones: number, start: number, rig?: TroopRig, guard?: GuardFall) {
    const scale = rig?.scale ?? 0.01
    const base = guard?.Fall.start ?? start
    const source = Array.from({ length: bones }, (_, bone) => {
        const m = new Matrix4()
        for (let i = 0; i < 12; i++)
            m.elements[4 * (i % 4) + Math.floor(i / 4)] =
                DataUtils.fromHalfFloat(data[(base * bones + bone) * 12 + i]!) / (i % 4 === 3 ? scale : 1)
        return m
    })
    for (let d = guard ? 1 : 0; d < 4; d++)
        for (let k = 1; k <= keys; k++) {
            const pose = source.slice()
            const chest = rig?.rider ? mountedFall(pose, rig, d, k) : footFall(pose, rig, d, k)
            arms(pose, rig, chest, d, k, source)
            if (rig) {
                // Settle the cloth with the body, including the shared fall rows.
                pose[rig.hem] = chest
                if (rig.pennant !== undefined) pose[rig.pennant] = pose[B.right + 2]!
            } else pose[20] = pose[13]!
            const row = keyRow(start, d, k, guard)
            pose.forEach((matrix, bone) => {
                for (let i = 0; i < 12; i++)
                    data[(row * bones + bone) * 12 + i] = DataUtils.toHalfFloat(
                        matrix.elements[4 * (i % 4) + Math.floor(i / 4)]! * (i % 4 === 3 ? scale : 1),
                    )
            })
        }
}
