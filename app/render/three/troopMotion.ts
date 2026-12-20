import * as T from 'three'
import type { Soldier } from '../../types/game'
import { B, bones, point as v, troops, type TroopRig } from './troopRig'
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
// Rotate a bind segment onto the solved segment, scaling only along its axis.
function segment(a: P, b: P, start: P, end: P) {
    const dir = b.clone().sub(a),
        target = end.clone().sub(start)
    const stretch = target.length() / dir.length() - 1
    dir.normalize()
    const scale = new T.Matrix4()
    const { x, y, z } = dir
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
    return translation(start)
        .multiply(new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(dir, target.normalize())))
        .multiply(scale)
        .multiply(translation(a.clone().negate()))
}
const move = (at: P, to: P) => translation(to.clone().sub(at))
const point = (p: P, m: T.Matrix4) => p.clone().applyMatrix4(m)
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
    const t = (f - frames.strike) / 15
    const stroke = !r.pack && r.type !== 'scout' && t >= 0 && t <= 1 ? Math.sin(Math.PI * Math.pow(t, 0.72)) : 0
    const hit = f >= frames.hit && f < frames.aim ? Math.sin((Math.PI * (f - frames.hit)) / 7) : 0
    const fall = f >= frames.fall && f < frames.hit ? (f - frames.fall) / 15 : 0
    const roll = fall * fall * (3 - 2 * fall)
    // Mounts collapse onto the flank. Pitching them about the hooves
    // would leave the muzzle and the lance pointing into the sky.
    const drop = around(v(0, 0, 0), rider ? 0 : -1.52 * roll, 0, (rider ? 1.55 : 0.08) * roll)
    drop.setPosition(0, (rider ? 52 : 22) * roll, 0)
    const bob = travel ? (rider ? 4 : 2) * Math.cos(2 * phase) - 2 : breath * 0.7
    const chest = drop
        .clone()
        .multiply(translation(v(0, bob, 0)))
        .multiply(
            around(
                v(0, 95 + r.rise, 0),
                (run ? 0.12 : 0) + 0.12 * stroke - 0.27 * hit,
                (travel ? 0.095 * Math.sin(phase) : 0) - stroke * 0.36,
                0.055 * hit,
            ),
        )
    write(B.chest, chest)
    write(B.head, chest.clone().multiply(around(r.neck, -0.05 * breath - 0.06 * stroke, 0.19 * stroke)))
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
            const thrust = r.pike || rider
            pitch = thrust ? stroke * 0.16 + (r.pike ? 1.3 * roll : 0) : r.pack ? 0 : stroke * 1.17 - 0.14
            target.z += stroke * (thrust ? 29 : 22)
            target.y += stroke * (thrust ? 7 : 10)
        } else if (r.pike || r.type === 'infantry') target.z += stroke * 8
        if (!bow && travel && !rider) target.z += (i ? 1 : -1) * (r.pack ? 3 : 6) * Math.sin(phase)
        const mid = elbow.clone().addScaledVector(target.clone().sub(hand), 0.45)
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
        const angle = phase + (i % 2) * Math.PI + (hind ? Math.PI - 0.53 : 0) + (run && rider && i % 2 ? 1.83 : 0)
        const recover = travel ? Math.max(0, Math.cos(angle)) : 0
        const sweep = travel ? Math.sin(angle) * (rider ? 36 : run ? 29 : 21) : 0
        const lift = recover * recover * (run ? 23 : 12)
        const tip = foot.clone().add(v(0, lift, sweep))
        const root = hip.clone().add(v(0, bob, 0))
        const knee = joint.clone().add(v(0, 0.55 * lift + bob * 0.5, 0.46 * sweep + (hind ? -1 : 1) * recover * 13))
        write(bone, drop.clone().multiply(segment(hip, joint, root, knee)))
        write(bone + 1, drop.clone().multiply(segment(joint, foot, knee, tip)))
        write(bone + 2, drop.clone().multiply(move(foot, tip)))
    }
    legs.forEach(({ hip, knee, ankle }, i) => {
        if (rider) for (let j = 0; j < 3; j++) write(B.hip + i * 3 + j, chest)
        else stride(i, hip, knee, ankle, B.hip + 3 * i)
    })
    if (rider) {
        const back = drop.clone().multiply(translation(v(0, bob, 0)))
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
    row = 0
    incline = 0
    blend = 0
    private history = new WeakMap<Soldier, { hp: number; hit: number }>()
    sample(r: TroopRig, s: Soldier, time: number, interpolate = true) {
        let state = this.history.get(s)
        if (!state) {
            state = { hp: s.hp, hit: -Infinity }
            this.history.set(s, state)
        }
        if (s.hp < state.hp) state.hit = time
        state.hp = s.hp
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
        } else if (s.swing > 0) frame = frames.strike + Math.round(15 * clamp(1 - s.swing / 0.45))
        else if (time - state.hit < 0.36) frame = frames.hit + Math.round(7 * clamp((time - state.hit) / 0.36))
        else if (speed > 0.04 || s.moving) {
            const run = speed > (r.rider ? 144 : 81)
            const stride = (r.rider ? (run ? 4.1 : 3.1) : run ? 1.95 : 1.24) * METER
            const phase = s.gait / stride
            const count = run ? 24 : 28,
                first = run ? frames.run : frames.walk
            const pose = (phase - Math.floor(phase)) * count
            frame = first + Math.floor(pose)
            if (interpolate) {
                this.incline = start + first + ((Math.floor(pose) + 1) % count)
                this.blend = Math.fround(pose - Math.floor(pose))
            }
        } else frame = (Math.floor(time * 6) + s.id * 5) % frames.walk
        this.row = start + frame
    }
}
