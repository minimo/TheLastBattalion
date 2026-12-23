import { bend, segment } from './troopJoints'
import * as T from 'three'
import { bakeFalls, sampleFall, troopStride, poseOwners } from './troopFall'
import { restingPose, restRows } from './troopRest'
import { aimRows, bowFrame, bowPose, bowSocket, type Launch } from './archery'
import type { Soldier } from '../../types/game'
import { B, bones, lanceLength, lanceSlope, point as v, satchel, troops, type TroopRig } from './troopRig'
import { gaitPhase, strideLength, type GaitState } from './troopGait'
import { METER } from '../../game/dimensions'

// Rows 104–135 are role-specific. Rows 136–143 hold the opposite recoil.
const frames = {
    walk: 12,
    run: 40,
    strike: 64,
    fall: 80,
    hit: 96,
    extra: 104,
    second: 120,
    brace: 128,
    leftHit: 136,
    end: troopStride,
}
const tau = 2 * Math.PI
const clamp = (t: number) => Math.max(0, Math.min(1, t))
type P = T.Vector3
const translation = (p: P) => new T.Matrix4().makeTranslation(p.x, p.y, p.z)
function around(p: P, x: number, y = 0, z = 0) {
    return translation(p)
        .multiply(new T.Matrix4().makeRotationFromEuler(new T.Euler(x, y, z, 'YXZ')))
        .multiply(translation(p.clone().negate()))
}

const move = (at: P, to: P) => translation(to.clone().sub(at))
const point = (p: P, m: T.Matrix4) => p.clone().applyMatrix4(m)
const smooth = (t: number) => t * t * (3 - 2 * t)
function pulse(frame: number, start: number, peak: number, end: number) {
    return smooth(clamp(frame < peak ? (frame - start) / (peak - start) : (end - frame) / (end - peak)))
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
    const idle = f < frames.walk ? restingPose(f) : undefined
    const breath = idle?.breath ?? 0
    const sway = idle?.sway ?? 0,
        look = idle?.look ?? 0
    const engineer = r.type === 'engineer'
    const melee = !bow && !r.pack && r.type !== 'scout'
    const extra = f >= frames.extra && f < frames.second
    const build = engineer && extra
    const smash = engineer && f >= frames.second && f < frames.leftHit
    const working = build || smash
    const compact = melee && extra && !engineer
    const strike = !melee ? -1 : extra ? f - frames.extra : smash ? f - frames.second : f - frames.strike
    const drawFrame = bow ? bowFrame(f) : -1
    const aiming = drawFrame >= 0
    const pose = bow ? bowPose(r, drawFrame) : undefined
    const wind = pulse(strike, 0, 2, contact)
    const stroke = pulse(strike, 2, contact, r.orc && !r.pike ? 11 : 9)
    const follow = pulse(strike, contact, r.pike ? 7 : 8, 15)
    const thrust = r.pike || rider
    const attacking = strike > 0 && strike < 15
    const weight = compact ? 0.58 : 1
    // The blade stops first. Let the shoulder absorb the load one key
    // after contact, then recover more slowly for the heavier tools.
    const mass = smash ? 1.25 : engineer || !thrust ? 1 : rider ? 0.77 : 0.58
    const check = weight * mass * pulse(strike, contact, contact + 1, thrust ? 9 : 11)
    const loadSide = rider ? 0 : weight * (2.5 * wind - 3.6 * stroke - 1.7 * follow)
    const hitIndex = f >= frames.leftHit ? f - frames.leftHit : f - frames.hit
    const hit = hitIndex >= 0 && hitIndex < 8 ? pulse(hitIndex, 0, 2, 7) : 0
    const side = f >= frames.leftHit ? -1 : 1
    const shield = r.pike || r.type === 'infantry'
    const block = shield && f >= frames.second ? pulse(f - frames.second, 0, 2, 7) : 0
    const brace =
        shield && f >= frames.brace && f < frames.leftHit ? 0.6 + 0.2 * Math.sin(((f - frames.brace) * tau) / 8) : 0
    const deliver = r.pack && extra
    const pass = deliver ? f - frames.extra : -1
    const reach = pulse(pass, 3, 9, 15)
    const load = pulse(pass, 0, 3, 7)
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
        : -(idle?.lower ?? 0) * (rider ? 0.46 : 1)
    // The withers and croup rock around the seat. Use the very same
    // transform on the limb roots and tack, keeping stance targets in world space.
    const beat = run ? phase : 2 * phase
    const rock = rider && travel ? (r.wolf ? 0.064 : 0.047) * Math.sin(beat - 0.55) : 0
    const roll = rider && travel ? (run ? 0.022 : 0.038) * Math.sin(phase) : 0
    const seat = v(0, 88 + r.rise, 0)
    const back = rider ? translation(v(0, bob, 0)).multiply(around(seat, rock, 0, roll)) : undefined
    const absorb = rider && travel ? (run ? 0.055 : 0.027) * Math.cos(beat - 0.35) : 0
    const shift = v(
        !rider && travel ? -2.7 * Math.sin(phase) : loadSide - 3 * block - 3 * load + (rider ? 0 : 2.9 * sway),
        bob - (rider ? 0 : 3 * wind + (working ? 12 : 5) * stroke + 3 * follow + 1.8 * check + 4 * block + 2 * reach),
        rider ? 0 : weight * (-4 * wind + 8 * stroke + 2 * follow) - 2 * check - 4 * block + 3 * reach,
    )
    const torso = translation(shift).multiply(
        around(
            rider && travel ? seat : v(0, 95 + r.rise, 0),
            (run ? (rider ? (r.wolf ? 0.24 : 0.18) : 0.12) : (idle?.lean ?? 0)) +
                absorb +
                0.23 * rock -
                0.055 * check -
                (smash ? 0.18 : 0.09) * wind +
                (working ? 0.43 : 0.11) * stroke +
                0.09 * follow -
                0.27 * hit +
                0.12 * reach -
                0.07 * block,
            (rider ? -0.04 : -0.095) * wave +
                0.24 * look +
                weight * ((r.orc ? 0.29 : 0.2) * wind - 0.24 * stroke - (thrust ? 0.08 : 0.32) * follow) +
                side * 0.23 * hit +
                0.28 * load -
                0.16 * reach,
            side * 0.15 * hit - 0.09 * block - 0.028 * sway + (rider ? -0.36 * roll : 0.023 * wave + 0.012 * loadSide),
        ),
    )
    // Bend at the waist for high shots. The arms are solved against the
    // world-space bow below, so the bow never receives this pitch twice.
    if (aiming) torso.multiply(around(v(0, 95, 0), -0.18 * pose!.lift * pose!.rotation.elements[9]!, 0.16 * pose!.lift))
    const chest = torso
    write(B.chest, chest)
    // The belt flap hangs in front of a carrier. On the other rigs the
    // free edge trails behind the shoulders, out of phase with the stride.
    const trail = travel
        ? (run ? 0.22 : 0.085) + 0.044 * Math.sin(beat - 1.2)
        : 0.02 * breath + 0.13 * follow + 0.075 * hit - 0.04 * wind
    const drift = travel ? 0.09 * Math.sin(phase - 0.86) : 0.032 * sway + 0.06 * follow
    write(
        r.hem,
        chest.clone().multiply(around(v(0, 94 + r.rise, r.pack ? 15 : -20), r.pack ? -trail : trail, -drift, drift)),
    )
    write(
        B.head,
        chest
            .clone()
            .multiply(
                around(
                    r.neck,
                    (idle?.nod ?? 0) -
                        0.8 * absorb -
                        (rider && run ? 0.09 : 0) -
                        0.06 * stroke -
                        (aiming ? 0.38 * pose!.rotation.elements[9]! : 0),
                    (aiming ? -0.16 * pose!.lift : look) + 0.07 * wave - 0.12 * wind + 0.19 * stroke + 0.14 * follow,
                ),
            ),
    )
    const bowSpace = aiming ? torso.clone().invert() : new T.Matrix4()
    for (const [i, { shoulder, elbow, hand }] of arms.entries()) {
        const base = B.left + 3 * i
        const target = hand.clone()
        let pitch = 0
        if (deliver && !i) {
            // Reach around the left hip, take the pouch, then present it palm up.
            const grasp = satchel().add(v(0, 8, 0))
            if (pass <= 3) target.lerp(grasp, smooth(pass / 3))
            else if (pass <= 6) target.lerpVectors(grasp, v(-39, 110, 30), smooth((pass - 3) / 3))
            else if (pass <= 10) target.lerpVectors(v(-39, 110, 30), v(-13, 125, 69), smooth(clamp((pass - 6) / 3)))
            else target.lerp(v(-13, 125, 69), smooth((15 - pass) / 5))
            pitch = -0.45 * reach
            const bag = satchel()
            const parcel =
                pass < 3
                    ? new T.Matrix4()
                    : pass <= 10
                      ? move(bag, target.clone().add(v(0, -8, 0)))
                      : translation(bag).scale(v(0, 0, 0))
            write(B.parcel, chest.clone().multiply(parcel))
        } else if (pose) target.copy(i ? pose.hand : pose.grip).applyMatrix4(bowSpace)
        else if (i === 1) {
            pitch = thrust
                ? 0.13 * stroke + 0.06 * follow - 0.07 * wind
                : r.pack
                  ? 0
                  : -0.14 - 0.66 * wind + 1.13 * stroke + 0.82 * follow
            target.z += thrust ? -10 * wind + 23 * stroke + 5 * follow : -9 * wind + 17 * stroke + 4 * follow
            target.y += thrust ? -3 * wind + 7 * stroke + 2 * follow : 23 * wind + 10 * stroke - 7 * follow
            if (working) {
                target.set(
                    hand.x - 14 * stroke,
                    hand.y + (build ? 31 : 50) * wind - 28 * stroke,
                    hand.z - 17 * wind + 21 * stroke,
                )
                pitch = -0.14 - (build ? 0.65 : 1.08) * wind + (build ? 1.52 : 1.93) * stroke + 0.58 * follow
            } else if (!thrust) target.x -= (compact ? 3 : 16) * follow
            if (compact) {
                target.z = hand.z + (target.z - hand.z) * weight - 9 * stroke
                target.x -= 5 * (wind + stroke)
                pitch *= thrust ? 0.65 : 0.82
            }
            pitch -= (thrust ? 0.035 : 0.17) * check
            target.z -= (thrust ? 6 : 3) * check
            target.y += (thrust ? 1 : 4) * check
            if (r.pack && deliver) target.y += 6 * reach
            // Carry the staff clear of the ground as the torso pitches forward.
            if (r.pack && travel) target.y += run ? 13 : 3
            if (r.pack && idle) target.y += Math.max(0, idle.lower + 54 * idle.lean)
        } else if (shield) {
            target.z += weight * (4 * wind + 8 * stroke) - 6 * block - 4 * brace
            target.y += 11 * block + 6 * brace
            target.x += 8 * block + 6 * brace
            pitch = -0.16 * block - 0.07 * brace
        } else if (working) {
            target.y += 18 * wind
            target.z += 12 * stroke - 6 * wind
        }
        if (!bow && travel && !rider) target.z += (i ? 1 : -1) * (r.pack ? 3 : 6) * wave
        if (rider && travel) {
            // Follow the bit with a soft elbow. Keep the lance closer to level.
            const rein = i === 0 || r.type === 'scout'
            target.y += (rein ? -52 * rock : 0) + 34 * absorb
            target.z += 17 * absorb
            pitch -= absorb + (run ? 0.12 : 0)
        }
        const mid =
            !bow && (attacking || deliver || block || brace || (idle && r.pack) || travel)
                ? bend(shoulder, elbow, hand, shoulder, target, elbow.clone().sub(shoulder))
                : elbow.clone()
        if (pose) {
            const pole = i ? v(1, -0.5, -0.8) : v(-0.6, -1, 0)
            bend(shoulder, elbow, hand, shoulder, target, pole, mid)
        }
        const transform = (bone: number, m: T.Matrix4) => write(bone, chest.clone().multiply(m))
        transform(base, segment(shoulder, elbow, shoulder, mid))
        transform(base + 1, segment(elbow, hand, mid, target))
        if (pose) {
            const goal = i ? pose.hand : pose.grip
            const grip = translation(goal).multiply(pose.rotation).multiply(translation(hand.clone().negate()))
            transform(base + 2, bowSpace.clone().multiply(grip))
        } else {
            const grip = move(hand, target).multiply(around(hand, pitch))
            transform(base + 2, grip)
            if (i && r.pennant !== undefined) {
                const distance = lanceLength(rider) - 28
                const pin = hand.clone().add(v(0, lanceSlope(rider) * distance, distance))
                transform(r.pennant, grip.multiply(around(pin, 1.6 * trail, 2.3 * drift)))
            }
        }
    }
    if (r.pack && !deliver) write(B.parcel, chest)
    if (pose) {
        const space = chest.clone().multiply(bowSpace)
        const nock = arms[1]!.hand
        for (let i = 0; i < 2; i++) {
            const end = arms[0]!.hand.clone().add(v(0, i ? 70 : -70, -23))
            write(B.string + i, space.clone().multiply(segment(end, nock, pose.rotate(end), pose.string)))
        }
        const arrow = pose.nocked
            ? translation(pose.string).multiply(pose.rotation).multiply(translation(nock.clone().negate()))
            : translation(pose.grip).scale(v(0, 0, 0))
        write(B.arrow, space.multiply(arrow))
    }
    const stride = (i: number, hip: P, joint: P, foot: P, bone: number) => {
        const hind = i >= 2
        const root = point(hip, back ?? torso)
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
        } else if (attacking && !i && !rider) {
            const forward = smooth(clamp(strike / 4)) - smooth(clamp((strike - 9) / 6))
            tip.z += 12 * weight * forward
            tip.y += 5 * (pulse(strike, 0, 2, 4) + pulse(strike, 9, 12, 15))
        }
        const knee =
            travel || !!idle || (attacking && !rider)
                ? bend(hip, joint, foot, root, tip, v(i % 2 ? 0.13 : -0.13, 0, hind ? -1 : 1))
                : joint.clone().add(v(0, bob * 0.5, 0))
        write(bone, segment(hip, joint, root, knee))
        write(bone + 1, segment(joint, foot, knee, tip))
        write(bone + 2, move(foot, tip).multiply(around(foot, pitch)))
    }
    if (!rider) legs.forEach(({ hip, knee, ankle }, i) => stride(i, hip, knee, ankle, B.hip + 3 * i))
    if (back) {
        // Turn at the waist on a thrust. The seat and feet stay in the saddle.
        for (let i = 0; i < 6; i++) write(B.hip + i, back)
        write(B.mount, back)
        write(
            B.muzzle,
            back
                .clone()
                .multiply(
                    around(
                        v(0, 133, 70),
                        travel
                            ? (r.wolf ? 0.115 : 0.085) * Math.cos(beat - 0.7) - rock * 0.55
                            : 0.08 * breath + (idle?.lean ?? 0),
                        0.38 * look,
                    ),
                ),
        )
        write(
            B.tail,
            back
                .clone()
                .multiply(
                    around(
                        v(0, 127, -72),
                        travel ? -0.09 * Math.cos(beat - 1.1) : 0,
                        travel ? 0.21 * Math.sin(phase - 0.8) : 0.31 * sway - 0.38 * look,
                    ),
                ),
        )
        r.limbs.forEach(({ hip, joint, foot }, i) => stride(i, hip, joint, foot, B.limb + i * 3))
    }
}
let data: Uint16Array<ArrayBuffer> | undefined
function poseData() {
    if (!data) {
        data = new Uint16Array(troops.length * frames.end * bones * 12)
        for (const r of troops) {
            for (let f = 0; f < frames.end; f++) {
                if (poseOwners[r.id * frames.end + f] !== r.id) continue
                if (f < frames.fall || f >= frames.hit) bakeRow(r, f, data)
            }
        }
        for (const r of troops) bakeFalls(data, bones, r.id * frames.end, r)
    }
    return data
}
export function troopPoses() {
    const texture = new T.DataTexture(poseData(), bones * 3, frames.end * troops.length, T.RGBAFormat, T.HalfFloatType)
    texture.needsUpdate = true
    return texture
}

export function launchSocket(r: TroopRig, shot: Launch, base: number) {
    return bowSocket(poseData(), r.id * frames.end, r, shot, base)
}

export class TroopMotion {
    travelling = false
    row = 0
    incline = 0
    blend = 0
    private history = new WeakMap<Soldier, GaitState & { hp: number; hit: number }>()
    sample(r: TroopRig, s: Soldier, time: number, interpolate = true, offset = 0, detail = 0) {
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
        const combat = s.state === 'fight' || s.state === 'assault'
        const age = time - (s.impact?.time ?? state.hit)
        const blocked = s.impact?.shield && (r.pike || r.type === 'infantry')
        const windup = 0.2 + 0.05 * offset
        const ready = !s.moving && (combat || s.task) && s.attackTimer > 0 && s.attackTimer <= windup
        let frame = 0
        if (s.state === 'dead') return sampleFall(this, s, time, start, r.rider, offset)
        else if (age >= 0 && age < 0.36 && (blocked || s.swing <= 0.35)) {
            const recoil = blocked ? frames.second : (s.impact?.side ?? 0) < 0 ? frames.leftHit : frames.hit
            frame = recoil + Math.round((7 * age) / 0.36)
        } else if (r.bow && (s.swing >= 0.55 || (s.arrows > 0 && (s.swing > 0 || (!s.moving && combat))))) {
            aimRows(this, start, s.aim, s.swing, s.arrows > 0)
            return
        } else if (r.pack && s.task === 'deliver' && !s.moving) {
            const elapsed = Math.max(0, time - (s.deliveryStart ?? 0) - offset * 0.3)
            const pass = (elapsed * 10) % 16
            const index = Math.floor(pass)
            frame = frames.extra + index
            // Interpolate the free hand. At hand-off the parcel changes ownership
            // in one frame, so never interpolate its hidden transform across that edge.
            if (index !== 10 && index !== 15) {
                this.incline = start + frame + 1
                this.blend = Math.fround(pass - index)
            }
        } else if (!r.bow && !r.pack && r.type !== 'scout' && (s.swing > 0 || ready)) {
            // Vary preparation and recovery, keeping contact on the damage tick.
            const fraction = s.swing > 0 ? clamp((0.45 - s.swing) / (0.45 - offset * 0.06)) : 0
            const index =
                s.swing > 0
                    ? contact + Math.round((15 - contact) * fraction)
                    : Math.round(contact * (1 - s.attackTimer / windup))
            const close = (s.crowding ?? 0) >= 0.45 && r.type !== 'engineer'
            frame =
                (s.task === 'demolish' ? frames.second : s.task === 'build' || close ? frames.extra : frames.strike) +
                index
        } else if (speed > 0.04 || s.moving) {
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
        } else if (combat && (r.type === 'infantry' || r.pike))
            frame = frames.brace + ((Math.floor(time * 5) + s.id * 3) % 8)
        else return restRows(this, start, s, time, offset, detail)
        this.row = start + frame
    }
}
