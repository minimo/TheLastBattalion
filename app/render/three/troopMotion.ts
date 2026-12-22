import * as T from 'three'
import type { Soldier } from '../../types/game'
import { B, bones, point as v, troops, type TroopRig } from './troopRig'
import { gaitPhase, strideLength, type GaitState } from './troopGait'
import { METER } from '../../game/dimensions'

const frames = { idle: 0, walk: 12, run: 40, strike: 64, fall: 80, hit: 96, aim: 104, elevated: 124, end: 144 }
const tau = 2 * Math.PI
const clamp = (t: number) => Math.max(0, Math.min(1, t))
type P = T.Vector3
const translation = (p: P) => new T.Matrix4().makeTranslation(p.x, p.y, p.z)
function around(p: P, x: number, y = 0, z = 0) {
    return translation(p)
        .multiply(new T.Matrix4().makeRotationFromEuler(new T.Euler(x, y, z, 'YXZ')))
        .multiply(translation(p.clone().negate()))
}

// Synchronous scratch only. Results always belong to the caller, so solving
// the next limb cannot overwrite a matrix or joint from the previous one.
const bindDir = new T.Vector3(),
    solvedDir = new T.Vector3(),
    axis = new T.Vector3()
const scale = new T.Matrix4(),
    rotation = new T.Quaternion()

// Rotate a bind segment onto the solved segment, scaling only along its axis.
export function segment(a: P, b: P, start: P, end: P, out = new T.Matrix4()) {
    bindDir.subVectors(b, a)
    solvedDir.subVectors(end, start)
    const stretch = solvedDir.length() / bindDir.length() - 1
    bindDir.normalize()
    const { x, y, z } = bindDir
    scale.set(
        1 + x * x * stretch,
        x * y * stretch,
        x * z * stretch,
        0,
        y * x * stretch,
        1 + y * y * stretch,
        y * z * stretch,
        0,
        z * x * stretch,
        z * y * stretch,
        1 + z * z * stretch,
        0,
        0,
        0,
        0,
        1,
    )
    rotation.setFromUnitVectors(bindDir, solvedDir.normalize())
    out.makeRotationFromQuaternion(rotation).multiply(scale)
    // Map the bind origin a onto start without two translation products.
    const m = out.elements
    m[12] = -a.x * m[0] - a.y * m[4] - a.z * m[8] + start.x
    m[13] = -a.x * m[1] - a.y * m[5] - a.z * m[9] + start.y
    m[14] = -a.x * m[2] - a.y * m[6] - a.z * m[10] + start.z
    return out
}
const move = (at: P, to: P) => translation(to.clone().sub(at))
const point = (p: P, m: T.Matrix4) => p.clone().applyMatrix4(m)
const smooth = (t: number) => t * t * (3 - 2 * t)
function pulse(frame: number, start: number, peak: number, end: number) {
    return smooth(clamp(frame < peak ? (frame - start) / (peak - start) : (end - frame) / (end - peak)))
}

// Solve the knee/elbow in the plane through the bend direction. The segment
// matrices still meet at the joint if a target is just beyond full extension.
export function bend(a: P, joint: P, b: P, start: P, end: P, pole: P, out = new T.Vector3()) {
    axis.subVectors(end, start)
    const d = axis.length()
    axis.normalize()
    const upper = a.distanceToSquared(joint),
        lower = b.distanceToSquared(joint)
    const along = (upper - lower + d * d) / (2 * d)
    pole.addScaledVector(axis, -pole.dot(axis)).normalize()
    return out
        .copy(start)
        .addScaledVector(axis, along)
        .addScaledVector(pole, Math.sqrt(Math.max(0, upper - along * along)))
}

const contact = 5
function bakeRow(r: TroopRig, f: number, atlas: Uint16Array) {
    const { arms, rider, bow, legs } = r
    const write = (bone: number, m: T.Matrix4) => {
        const offset = ((r.id * frames.end + f) * bones + bone) * 12
        for (let i = 0; i < 3; i++)
            for (let j = 0; j < 4; j++)
                atlas[offset + 4 * i + j] = T.DataUtils.toHalfFloat(m.elements[4 * j + i]! * (j === 3 ? r.scale : 1))
    }
    const walk = f >= frames.walk && f < frames.run,
        run = f >= frames.run && f < frames.strike,
        travel = walk || run
    const phase = tau * (walk ? (f - frames.walk) / 28 : run ? (f - frames.run) / 24 : 0)
    const breath = f < frames.walk ? Math.sin((tau * f) / frames.walk) : 0
    const strike = !r.pack && !bow && r.type !== 'scout' ? f - frames.strike : -1
    const wind = pulse(strike, 0, 2, contact)
    const stroke = pulse(strike, 2, contact, 10)
    const follow = pulse(strike, contact, 8, 15)
    const thrust = r.pike || rider
    const attacking = strike > 0 && strike < 15
    const hit = f >= frames.hit && f < frames.aim ? Math.sin((Math.PI * (f - frames.hit)) / 7) : 0
    const fall = f >= frames.fall && f < frames.hit ? (f - frames.fall) / 15 : 0
    const roll = fall * fall * (3 - 2 * fall)
    // Mounts collapse onto the flank. Pitching them about the hooves
    // would leave the muzzle and the lance pointing into the sky.
    const drop = around(v(0, 0, 0), rider ? 0 : -1.52 * roll, 0, (rider ? 1.55 : 0.08) * roll)
    drop.setPosition(0, (rider ? 52 : 22) * roll, 0)
    // Transfer weight onto the supporting foot. The rider and saddle share
    // the mount's vertical motion, but only the torso turns with the weapon.
    const wave = travel ? Math.cos(phase) : 0
    const bob = travel
        ? rider
            ? run
                ? 4 * Math.cos(phase) - 6
                : 2 * Math.cos(phase * 2) - 5
            : run
              ? -7 - 4 * Math.cos(2 * phase - 1.8)
              : -3.5 - 3 * Math.cos(2 * phase)
        : breath * 0.7
    const shift = v(
        !rider && travel ? -2.7 * Math.sin(phase) : 0,
        bob - (rider ? 0 : 3 * wind + 5 * stroke + 3 * follow),
        rider ? 0 : -4 * wind + 8 * stroke + 2 * follow,
    )
    const torso = translation(shift).multiply(
        around(
            v(0, 95 + r.rise, 0),
            (run ? 0.12 : 0) - 0.065 * wind + 0.1 * stroke + 0.09 * follow - 0.27 * hit,
            -0.095 * wave + 0.18 * wind - 0.24 * stroke - (thrust ? 0.1 : 0.28) * follow,
            0.055 * hit + (rider ? 0 : 0.023 * wave),
        ),
    )
    const chest = drop.clone().multiply(torso)
    write(B.chest, chest)
    write(
        B.head,
        chest
            .clone()
            .multiply(
                around(r.neck, -0.05 * breath - 0.06 * stroke, 0.07 * wave - 0.12 * wind + 0.19 * stroke + 0.14 * follow),
            ),
    )
    const aim = bow && f >= frames.aim
    const drawFrame = (f - frames.aim) % 20
    const draw = aim ? clamp((drawFrame - 4) / 14) : 0
    const tilt = aim ? (f >= frames.elevated ? -0.55 : 0) + 0.15 * Math.sin(Math.PI * clamp(drawFrame / 10)) : 0.53
    const bowPivot = v(0, 147, 8)
    const bowRotation = around(bowPivot, tilt, aim ? 0 : -0.21, aim ? -0.05 : -0.42)
    const grip = arms[0]!.hand,
        string = arms[1]!.hand
    const pulled = string.clone().lerp(grip, 0.57 * (1 - draw))
    const gripTo = point(grip, bowRotation),
        stringTo = point(pulled, bowRotation)
    for (const [i, { shoulder, elbow, hand }] of arms.entries()) {
        const base = B.left + 3 * i
        const target = hand.clone()
        let pitch = 0
        if (bow) target.copy(i ? stringTo : gripTo)
        else if (i === 1) {
            pitch = thrust
                ? 0.13 * stroke + 0.06 * follow - 0.07 * wind + (r.pike ? 1.3 * roll : 0)
                : r.pack
                  ? 0
                  : -0.14 - 0.66 * wind + 1.13 * stroke + 0.82 * follow
            target.z += thrust ? -10 * wind + 23 * stroke + 5 * follow : -9 * wind + 17 * stroke + 4 * follow
            target.y += thrust ? -3 * wind + 7 * stroke + 2 * follow : 23 * wind + 10 * stroke - 7 * follow
            if (!thrust) target.x -= 12 * follow
            // Carry the staff clear of the ground as the torso pitches forward.
            if (r.pack && travel) target.y += run ? 13 : 3
        } else if (r.pike || r.type === 'infantry') target.z += 4 * wind + 8 * stroke
        if (!bow && travel && !rider) target.z += (i ? 1 : -1) * (r.pack ? 3 : 6) * wave
        const mid =
            !bow && (attacking || (travel && !rider))
                ? bend(shoulder, elbow, hand, shoulder, target, elbow.clone().sub(shoulder))
                : elbow.clone()
        if (bow) {
            if (i === 0)
                mid.copy(shoulder)
                    .lerp(target, 0.48)
                    .add(v(-5, -4, 0))
            else mid.copy(target).add(v(25, aim ? -4 : -16, -21))
        }
        const transform = (bone: number, m: T.Matrix4) => write(bone, chest.clone().multiply(m))
        transform(base, segment(shoulder, elbow, shoulder, mid))
        transform(base + 1, segment(elbow, hand, mid, target))
        transform(
            base + 2,
            move(hand, target).multiply(
                bow ? around(hand, tilt, aim ? 0 : -0.21, aim ? -0.05 : -0.42) : around(hand, pitch),
            ),
        )
    }
    if (bow) {
        for (let i = 0; i < 2; i++) {
            const end = grip.clone().add(v(0, i ? 70 : -70, -23))
            write(B.string + i, chest.clone().multiply(segment(end, string, point(end, bowRotation), stringTo)))
        }
        // The released arrow is simulated separately. Collapse the nock at the grip.
        const arrow =
            aim && drawFrame >= 10
                ? move(string, stringTo).multiply(around(string, tilt, 0, -0.05))
                : translation(gripTo).scale(v(0, 0, 0))
        write(B.arrow, chest.clone().multiply(arrow))
    }
    const stride = (i: number, hip: P, joint: P, foot: P, bone: number) => {
        const hind = i >= 2
        const root = rider ? hip.clone().add(v(0, bob, 0)) : point(hip, torso)
        const tip = foot.clone()
        let pitch = 0
        if (travel) {
            // Two beats on foot, four on horseback. In a gallop the hind
            // pair pushes off before the forelegs land in quick succession.
            const landing = rider ? (run ? [0, 3, 17, 20][i]! / 24 : [0, 2, 3, 1][i]! / 4) : i / 2
            const stance = rider ? (run ? 6 / 24 : 12 / 28) : run ? 8 / 24 : 14 / 28
            const cycle = (phase / tau + 1 - landing) % 1
            const swing = clamp((cycle - stance) / (1 - stance))
            // During stance the root's forward travel cancels this displacement
            // exactly. Match its velocity at both ends of the return curve.
            const length = strideLength(rider, run, r.scale) / (METER * r.scale)
            tip.z = hip.z + length * (stance / 2 - cycle + smooth(swing))
            const lift = Math.sin(Math.PI * swing)
            tip.y += lift * lift * (rider ? (run ? 38 : 24) : run ? 25 : 14)
            pitch = Math.sin(tau * swing) * lift * (run ? 0.47 : 0.24)
        } else if (attacking && !i) {
            const forward = smooth(clamp(strike / 4)) - smooth(clamp((strike - 9) / 6))
            tip.z += 12 * forward
            tip.y += 5 * (pulse(strike, 0, 2, 4) + pulse(strike, 9, 12, 15))
        }
        const knee =
            travel || (attacking && !rider)
                ? bend(hip, joint, foot, root, tip, v(i % 2 ? 0.13 : -0.13, 0, hind ? -1 : 1))
                : joint.clone().add(v(0, bob * 0.5, 0))
        write(bone, drop.clone().multiply(segment(hip, joint, root, knee)))
        write(bone + 1, drop.clone().multiply(segment(joint, foot, knee, tip)))
        write(bone + 2, drop.clone().multiply(move(foot, tip)).multiply(around(foot, pitch)))
    }
    if (!rider) legs.forEach(({ hip, knee, ankle }, i) => stride(i, hip, knee, ankle, B.hip + 3 * i))
    if (rider) {
        const back = drop.clone().multiply(translation(v(0, bob, 0)))
        // Turn at the waist on a thrust. The seat and feet stay in the saddle.
        for (let i = 0; i < 6; i++) write(B.hip + i, back)
        write(B.mount, back)
        write(B.muzzle, back.clone().multiply(around(v(0, 133, 70), travel ? 0.08 * Math.cos(phase * 2) : 0.04 * breath)))
        write(B.tail, back.clone().multiply(around(v(0, 127, -72), 0, 0.17 * (travel ? Math.sin(phase) : breath))))
        r.limbs.forEach(({ hip, joint, foot }, i) => stride(i, hip, joint, foot, B.limb + i * 3))
    }
}
let data: Uint16Array<ArrayBuffer> | undefined
export function troopPoses() {
    if (!data) {
        data = new Uint16Array(troops.length * frames.end * bones * 12)
        for (const r of troops) for (let f = 0; f < frames.end; f++) bakeRow(r, f, data)
    }
    const texture = new T.DataTexture(data, bones * 3, frames.end * troops.length, T.RGBAFormat, T.HalfFloatType)
    texture.needsUpdate = true
    return texture
}

export class TroopMotion {
    travelling = false
    row = 0
    incline = 0
    blend = 0
    private history = new WeakMap<Soldier, GaitState & { hp: number; hit: number }>()
    sample(r: TroopRig, s: Soldier, time: number, interpolate = true, offset = 0) {
        let state = this.history.get(s)
        if (!state) {
            state = { hp: s.hp, hit: -Infinity, shift: 0 }
            this.history.set(s, state)
        }
        if (s.hp < state.hp) state.hit = time
        state.hp = s.hp
        this.travelling = false
        this.incline = this.blend = 0
        const start = r.id * frames.end
        const speed = s.vx * s.vx + s.vy * s.vy
        let frame = 0
        if (s.state === 'dead') frame = frames.fall + Math.round(15 * clamp((time - s.deathTime) / 0.8))
        else if (r.bow && (s.swing > 0 || (!s.moving && s.state === 'fight' && s.aim > 0))) {
            const draw = s.arrows > 0 ? Math.round(clamp(1 - s.swing / 0.7) * 19) : 0
            frame = frames.aim + draw
            this.incline = start + frames.elevated + draw
            this.blend = Math.fround(clamp(s.aim / 0.55))
        } else if (s.swing > 0) frame = frames.strike + contact + Math.round((15 - contact) * clamp(1 - s.swing / 0.45))
        else if (
            !s.moving &&
            !r.bow &&
            !r.pack &&
            r.type !== 'scout' &&
            (s.state === 'fight' || s.state === 'assault') &&
            s.attackTimer > 0 &&
            s.attackTimer <= 0.2
        )
            frame = frames.strike + Math.round(contact * (1 - s.attackTimer / 0.2))
        else if (time - state.hit < 0.36) frame = frames.hit + Math.round(7 * clamp((time - state.hit) / 0.36))
        else if (speed > 0.04 || s.moving) {
            this.travelling = true
            const phase = gaitPhase(state, s, speed, r.rider, r.scale, offset)
            const run = state.running
            const count = run ? 24 : 28,
                first = run ? frames.run : frames.walk
            // Round at the same precision as the pose stream. A full stride
            // can land a double-precision ulp short of the next cycle.
            const pose = Math.fround(phase * count)
            const index = pose === count ? 0 : Math.floor(pose)
            frame = first + index
            if (interpolate) {
                this.incline = start + first + ((index + 1) % count)
                this.blend = pose - Math.floor(pose)
            }
        } else frame = (Math.floor(time * 6) + s.id * 5) % frames.walk
        this.row = start + frame
    }
}
