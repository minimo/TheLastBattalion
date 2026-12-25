import { bend, segment } from './troopJoints'
import * as T from 'three'
import { bakeFalls, sampleFall, troopStride, poseOwners } from './troopFall'
import { restingPose, restRows } from './troopRest'
import { aimRows, bowFrame, bowPose, bowSocket, drawingElbow, fitBowReach, raiseFraction, type Launch } from './archery'
import type { Soldier } from '../../types/game'
import { B, bones, lanceLength, lanceSlope, point as v, satchel, troops, type TroopRig } from './troopRig'
import { gaitPhase, movementHeading, runWeight, travelWeight, strideLength, type GaitState } from './troopGait'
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
    raise: 144,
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

// Both lancers use their block keys to lower the lance and leave their
// brace keys free for combat gaits.
const raiseStart = (r: TroopRig) => r.lancer ? frames.second : frames.raise
const raiseEnd = (r: TroopRig) => r.lancer ? frames.brace : frames.end
const armedGaits = new Map<number, number[]>()
const available: number[] = []
const lastHitKey = frames.extra - frames.hit - 1
const armedCount = (frames.strike - frames.walk) / 2
for (const r of troops) {
    if (r.pike || r.bow || r.type === 'infantry') continue
    if (r.lancer) for (let f = frames.brace; f < frames.leftHit; f++) available.push(r.id * frames.end + f)
    for (let f = frames.raise; f < frames.end; f++) available.push(r.id * frames.end + f)
}
// Both recoil directions start and end in the same pose. Share those
// endpoints so mounted combat keeps its full stride within the atlas.
for (const r of troops) {
    const first = r.id * frames.end + frames.leftHit
    available.push(first, first + lastHitKey)
}
for (const r of troops) {
    if (!r.pike && !r.lancer && r.type !== 'infantry') continue
    const rows = available.splice(0, armedCount)
    if (rows.length !== armedCount) throw Error('Insufficient combat gait storage')
    armedGaits.set(r.id, rows)
    for (const row of rows) poseOwners[row] = r.id
}

const contact = 5
function bakeRow(r: TroopRig, f: number, atlas: Uint16Array, armedRow?: number) {
    const { arms, rider, bow, legs } = r
    const write = (bone: number, m: T.Matrix4) => {
        const offset = ((armedRow ?? r.id * frames.end + f) * bones + bone) * 12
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
    const raising = f >= raiseStart(r) && f < raiseEnd(r)
    const raise = raising ? smooth((f - raiseStart(r)) / (raiseEnd(r) - raiseStart(r) - 1)) : 0
    const relaxed = armedRow === undefined && (idle || travel || raising) ? 1 - raise : 0
    const carry = rider ? 0 : relaxed
    const lanceCarry = r.lancer ? relaxed : r.pike ? carry : 0
    const onFoot = travel && !rider
    const beatPhase = phase + (run ? 0.35 : -0.1)
    const wave = travel ? Math.cos(rider ? phase : beatPhase) : 0
    const swing = onFoot ? Math.cos(phase + (run ? 0.24 : -0.16)) : 0
    const lean = run
        ? rider
            ? r.wolf ? 0.24 : 0.18
            : (r.human ? 0.08 : -0.025) + 0.018 * Math.sin(2 * phase)
        : (idle?.lean ?? 0) - carry * (r.human ? 0.06 : 0.11)
    const pose = bow ? bowPose(r, drawFrame, raise, swing, lean, run) : undefined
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
    const bob = travel
        ? rider
            ? run
                ? 4 * Math.cos(phase) - 6
                : 2 * Math.cos(phase * 2) - 5
            : run
              ? -6.4 + 2.9 * Math.cos(2 * phase + 1.03)
              : -1.35 - 3.1 * Math.cos(2 * phase - 0.28)
        : 1.5 * carry - (idle?.lower ?? 0) * (rider ? 0.46 : 1)
    // The withers and croup rock around the seat. Use the very same
    // transform on the limb roots and tack, keeping stance targets in world space.
    const beat = run ? phase : 2 * phase
    const rock = rider && travel ? (r.wolf ? 0.064 : 0.047) * Math.sin(beat - 0.55) : 0
    const roll = rider && travel ? (run ? 0.022 : 0.038) * Math.sin(phase) : 0
    const seat = v(0, 88 + r.rise, 0)
    const back = rider ? translation(v(0, bob, 0)).multiply(around(seat, rock, 0, roll)) : undefined
    const absorb = rider && travel ? (run ? 0.055 : 0.027) * Math.cos(beat - 0.35) : 0
    const shift = v(
        onFoot ? -(run ? 1.6 : 2.7) * Math.sin(beatPhase) : loadSide - 3 * block - 3 * load + (rider ? 0 : 2.9 * sway),
        bob - (rider ? 0 : 3 * wind + (working ? 12 : 5) * stroke + 3 * follow + 1.8 * check + 4 * block + 2 * reach),
        rider ? 0 : weight * (-4 * wind + 8 * stroke + 2 * follow) - 2 * check - 4 * block + 3 * reach,
    )
    const torso = translation(shift).multiply(
        around(
            rider && travel ? seat : v(0, 95 + r.rise, 0),
            lean +
                absorb +
                0.23 * rock -
                0.055 * check -
                (smash ? 0.18 : 0.09) * wind +
                (working ? 0.43 : 0.11) * stroke +
                0.09 * follow -
                0.27 * hit +
                0.12 * reach -
                0.07 * block,
            (rider ? -0.04 : run ? -0.14 : -0.105) * wave +
                0.24 * look +
                weight * ((r.orc ? 0.29 : 0.2) * wind - 0.24 * stroke - (thrust ? 0.08 : 0.32) * follow) +
                side * 0.23 * hit +
                0.28 * load -
                0.16 * reach,
            side * 0.15 * hit - 0.09 * block - 0.028 * sway + (rider ? -0.36 * roll : 0.016 * wave + 0.012 * loadSide),
        ),
    )
    // Bend at the waist for high shots. The arms are solved against the
    // world-space bow below, so the bow never receives this pitch twice.
    const drawTurn = aiming ? 0.49 * pose!.lift : 0
    if (aiming && pose) {
        torso.multiply(around(v(0, 95, 0), -0.18 * pose.lift * pose.rotation.elements[9]!, drawTurn))
        fitBowReach(r, pose, torso)
    }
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
                        (rider ? (run ? 0.09 : 0) : onFoot ? lean : 0) -
                        0.06 * stroke -
                        (aiming ? 0.38 * pose!.rotation.elements[9]! : 0),
                    look - drawTurn + 0.07 * wave - 0.12 * wind + 0.19 * stroke + 0.14 * follow,
                ),
            ),
    )
    const bowSpace = aiming ? torso.clone().invert() : new T.Matrix4()
    for (const [i, { shoulder, elbow, hand }] of arms.entries()) {
        const base = B.left + 3 * i
        const transform = (bone: number, m: T.Matrix4) => write(bone, chest.clone().multiply(m))
        // A free arm swings from the shoulder. Preserve both segment lengths
        // even on the archer, whose bow grip has a long reach across the body.
        if (onFoot && ((bow && i === 1) || (engineer && i === 0))) {
            const side = i ? 1 : -1
            const drive = side * swing
            const upper = run ? -0.5 + 0.64 * drive : -0.32 + 0.42 * drive
            const fore = run ? (bow ? 1.18 + 0.86 * drive : 1.39 + 0.72 * drive) : 0.33 + 0.43 * drive
            const mid = v(side * 0.41, -Math.cos(upper), Math.sin(upper))
                .setLength(shoulder.distanceTo(elbow)).add(shoulder)
            const palm = v(-0.12 * swing, -Math.cos(fore), Math.sin(fore))
                .setLength(elbow.distanceTo(hand)).add(mid)
            transform(base, segment(shoulder, elbow, shoulder, mid))
            transform(base + 1, segment(elbow, hand, mid, palm))
            transform(base + 2, move(hand, palm).multiply(around(hand, 1.15 - fore)))
            continue
        }
        const target = hand.clone()
        let pitch = 0,
            yaw = 0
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
        if (carry && !bow && !r.pack) {
            if (!i && shield) {
                target.lerp(v(-38 * r.wide, (run ? 104 : 91) - 3 * swing, (run ? 24 : 15) - 9 * swing), carry)
                yaw = (run ? -0.88 : -1.15) * carry
            } else if (i && r.pike) {
                target.lerp(v(35 * r.wide, run ? 102 + swing : 99, 18 + (run ? 10 : 6) * swing), carry)
            } else if (run) {
                target.set(35 * r.wide, 96 + 9 * swing, 19 + 20 * swing)
                pitch += 1.35 - 0.32 * swing
            } else {
                target.lerp(v((i ? 35 : -31) * r.wide, 82 + 6 * swing ** 2, 10 + (i ? 19 : -19) * swing), carry)
                pitch += carry * (i ? 1.74 - 0.24 * swing : 0.92 + 0.27 * swing)
            }
        }
        if ((r.pack && travel) || armedRow !== undefined) target.z += (i ? 1 : -1) * (run ? 6 : 3) * swing
        if (rider && travel) {
            // Follow the bit with a soft elbow. Keep the lance closer to level.
            const rein = i === 0 || r.type === 'scout'
            target.y += (rein ? -52 * rock : 0) + 34 * absorb
            target.z += 17 * absorb
            pitch -= absorb + (run ? 0.12 : 0)
        }
        // Keep the butt outside the mount's shoulder and the rider's
        // knee. Only the right arm moves, leaving the reins in the left.
        if (i && r.lancer && lanceCarry) target.lerp(v(49, 183 + 18 * absorb, 46), lanceCarry)
        const mid =
            !bow && (attacking || deliver || block || brace || (idle && r.pack) || travel || carry || (i && lanceCarry))
                ? bend(
                      shoulder, elbow, hand, shoulder, target,
                      elbow.clone().sub(shoulder).lerp(v(i ? 13 : -13, -20, -24), carry),
                  )
                : elbow.clone()
        if (pose) {
            const pole = i ? drawingElbow(drawFrame, raise) : v(-0.6, -1, -carry)
            bend(shoulder, elbow, hand, shoulder, target, pole, mid)
        }
        transform(base, segment(shoulder, elbow, shoulder, mid))
        transform(base + 1, segment(elbow, hand, mid, target))
        if (pose) {
            const goal = i ? pose.hand : pose.grip
            const orientation = i && carry ? new T.Matrix4().makeRotationX(0.9 * carry) : pose.rotation
            const grip = translation(goal).multiply(orientation).multiply(translation(hand.clone().negate()))
            transform(base + 2, bowSpace.clone().multiply(grip))
        } else {
            const grip = move(hand, target).multiply(around(hand, pitch, yaw))
            if (i && lanceCarry) {
                // Cancel the rider's pitch and roll even at a gallop.
                const tilt = rider ? 0 : run ? 0.48 - 0.06 * swing : 0.028 * swing
                const upright = new T.Quaternion().setFromAxisAngle(v(1, 0, 0), Math.atan(lanceSlope(rider)) - Math.PI / 2 + tilt)
                const local = new T.Quaternion().setFromRotationMatrix(chest).invert().multiply(upright)
                const turn = new T.Quaternion().slerp(local, lanceCarry)
                grip.makeRotationFromQuaternion(turn).setPosition(target.clone().sub(hand.clone().applyQuaternion(turn)))
            }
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
    // The pelvis turns towards the leading leg, opposite the shoulders.
    const pelvis = onFoot ? translation(shift).multiply(around(v(0, 88, 0), 0, 0.108 * wave, 0.016 * wave)) : back ?? torso
    const stride = (i: number, hip: P, joint: P, foot: P, bone: number) => {
        const hind = i >= 2
        const root = point(hip, pelvis)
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
            if (!rider) tip.x = hip.x + (i ? 1 : -1) * (run ? -2 : 0)
            tip.z = hip.z + length * (stance / 2 - cycle + smooth(swing))
            const lift = Math.sin(Math.PI * swing)
            if (rider) {
                tip.y += lift * lift * (run ? 38 : 24)
                pitch = Math.sin(tau * swing) * lift * (run ? 0.47 : 0.24)
            } else {
                // Match the guard's heel recovery. Delay the foot until the
                // knee leads, without changing velocity at either contact.
                const early = Math.cos(Math.PI * swing)
                tip.z -= length * (run ? 0.94 : 0.46) * (swing * (1 - swing)) ** 2
                tip.y += lift * lift * (run ? 28.5 + 14.8 * early : 8.9 + 4.3 * early)
                pitch = lift * lift * (run ? 0.66 + 1.13 * early : 0.12 + 0.45 * early)
            }
        } else if (attacking && !i && !rider) {
            const forward = smooth(clamp(strike / 4)) - smooth(clamp((strike - 9) / 6))
            tip.z += 12 * weight * forward
            tip.y += 5 * (pulse(strike, 0, 2, 4) + pulse(strike, 9, 12, 15))
        }
        const knee =
            travel || !!idle || raising || (attacking && !rider)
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
            const rows = armedGaits.get(r.id)
            if (rows) for (const [i, row] of rows.entries()) bakeRow(r, frames.walk + 2 * i, data, row)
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
    heading = 0
    drawRow = 0
    drawIncline = 0
    drawMix = 0
    bank = 0
    upper = -1
    crossfade = false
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
        this.drawMix = 0
        this.bank = 0
        this.upper = -1
        this.crossfade = false
        // A resting formation needs no turn history until its first step.
        this.heading = interpolate && (s.moving || state.facing !== undefined || s.impact)
            ? movementHeading(state, s, time, r.rider)
            : s.heading
        this.travelling = false
        this.incline = this.blend = 0
        const start = r.id * frames.end
        const speed = s.vx * s.vx + s.vy * s.vy
        const combat = s.state === 'fight' || s.state === 'assault'
        const age = time - (s.impact?.time ?? state.hit)
        const blocked = s.impact?.shield && (r.pike || r.type === 'infantry')
        const moving = !!s.moving || (!combat && s.state !== 'hold' && speed > 0.04)
        const smoothStop = interpolate && !r.rider && !combat && !s.swing && !s.task && !s.weaponReady &&
            s.state !== 'dead' && age >= 0.36
        const travel = travelWeight(state, time, moving, smoothStop)
        const windup = 0.2 + 0.05 * offset
        const ready = !s.moving && (combat || s.task) && s.attackTimer > 0 && s.attackTimer <= windup
        let frame = 0
        if (s.state === 'dead') return sampleFall(this, s, time, start, r.rider, offset)
        else if (age >= 0 && age < 0.36 && s.swing <= 0.35) {
            // Redirect both endpoints of a left hit to the shared right
            // endpoint. The adjacent atlas rows belong to other soldiers.
            const t = lastHitKey * age / 0.36
            const key = Math.round(t)
            const left = (s.impact?.side ?? 0) < 0
            const hitRow = (k: number) =>
                (blocked ? frames.second : left && k > 0 && k < lastHitKey ? frames.leftHit : frames.hit) + k
            frame = hitRow(key)
            this.incline = start + hitRow(key + (t > key ? 1 : key ? -1 : 0))
            this.blend = Math.abs(t - key)
        } else if (!s.moving && !s.swing && s.weaponReady && s.weaponReady < 1 && (!r.bow || s.arrows > 0)) {
            // The first part brings the bow up and reaches over the shoulder.
            // Reuse the normal nock and draw keys for the rest of the first shot.
            if (r.bow && s.weaponReady >= raiseFraction) {
                aimRows(this, start, s.aim, s.weaponReady, true, detail ? this : undefined)
                return
            }
            const t = (s.weaponReady / (r.bow ? raiseFraction : 1)) * (raiseEnd(r) - raiseStart(r) - 1)
            frame = raiseStart(r) + Math.floor(t)
            this.incline = start + frame + 1
            this.blend = Math.fround(t % 1)
        } else if (r.bow && (s.swing >= 0.55 || (s.arrows > 0 && (s.swing > 0 || (!s.moving && combat))))) {
            // The 0.7 s cycle begins at release, including the final shot.
            aimRows(this, start, s.aim, 1 - s.swing / 0.7, s.arrows > 0, detail ? this : undefined)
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
        } else if (travel > 0) {
            this.travelling = true
            const phase = !moving && state.lastPhase !== undefined
                ? state.lastPhase : gaitPhase(state, s, speed, r.rider, r.scale, offset)
            state.lastPhase = phase
            if (smoothStop) this.bank = (state.bank ?? 0) * travel
            if (travel < 1) {
                const count = state.running ? 24 : 28
                restRows(this, start, s, time, offset, 0)
                this.incline = this.row
                this.row = start + (state.running ? frames.run : frames.walk) + Math.round(phase * count) % count
                this.blend = 1 - travel
                this.crossfade = true
                return
            }
            const mix = interpolate ? runWeight(state, time) : 0
            const run = state.running
            const readiness = s.weaponReady ?? 0
            const combatRows = readiness > 0 ? armedGaits.get(r.id) : undefined
            const armed = readiness >= 0.5 ? combatRows : undefined
            if (combatRows && readiness < 1) {
                this.upper = start + raiseStart(r) + readiness * (raiseEnd(r) - raiseStart(r) - 1)
            }
            if (combatRows && readiness < 1 && detail < 1) {
                // At distance use the two existing instance rows. The near
                // solver replaces the arms with the actual lift trajectory.
                const count = run ? 12 : 14
                const i = Math.round(phase * count) % count
                this.row = start + (run ? frames.run : frames.walk) + 2 * i
                this.incline = combatRows[(run ? 14 : 0) + i]!
                this.blend = smooth(readiness)
                return
            }
            if (interpolate && mix > 0 && mix < 1) {
                this.row = armed ? armed[Math.round(phase * 14) % 14]! : start + frames.walk + Math.round(phase * 28) % 28
                this.incline = armed ? armed[14 + Math.round(phase * 12) % 12]! : start + frames.run + Math.round(phase * 24) % 24
                this.blend = mix
                this.crossfade = true
                return
            }
            const count = (run ? 24 : 28) / (armed ? 2 : 1)
            const first = run ? frames.run : frames.walk
            // Round at the same precision as the pose stream. A full stride
            // can land a double-precision ulp short of the next cycle.
            const pose = Math.fround(phase * count)
            const index = pose === count ? 0 : Math.floor(pose)
            const next = (index + 1) % count
            const base = armed ? (first - frames.walk) / 2 : start + first
            this.row = armed ? armed[base + index]! : base + index
            if (interpolate) {
                this.incline = armed ? armed[base + next]! : base + next
                this.blend = pose - Math.floor(pose)
            }
            return
        } else if (combat && (r.type === 'engineer' || r.lancer)) frame = frames.strike
        else if (combat && (r.type === 'infantry' || r.pike))
            frame = frames.brace + ((Math.floor(time * 5) + s.id * 3) % 8)
        else return restRows(this, start, s, time, offset, detail)
        this.row = start + frame
    }
}
