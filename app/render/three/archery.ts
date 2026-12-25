import * as T from 'three'
import type { Arrow } from '../../types/game'
import { METER } from '../../game/dimensions'
import { B, bones, point, type TroopRig } from './troopRig'
import { packPose, poseRows, troopSeed } from './troopVariation'

// Archers have no melee strike. Combine those 16 rows and 32 bow rows
// to cover even point-blank shots, without enlarging the shared pose texture.
const pitches = [0, 0.55, 1.08, Math.PI / 2]
const steps = 12
const full = steps - 1
const reachString = 6
export const raiseFraction = reachString / full

export function bowFrame(row: number) {
    if (row >= 104 && row < 136) return row - 104 + 16
    return row >= 64 && row < 80 ? row - 64 : -1
}
function atlasRow(angle: number, step: number) {
    const index = angle * steps + step
    return index < 16 ? 64 + index : 104 + index - 16
}

export type DrawSample = { drawRow: number; drawIncline: number; drawMix: number }

export function aimRows(
    out: { row: number; incline: number; blend: number },
    start: number,
    aim: number,
    progress: number,
    loaded: boolean,
    detail?: DrawSample,
) {
    const pitch = Math.min(Math.PI / 2, Math.max(0, aim))
    const low = pitch <= pitches[1]! ? 0 : pitch <= pitches[2]! ? 1 : 2
    const key = Math.min(loaded ? full : 4, Math.max(0, progress * full))
    // Keep the arrow hidden until the hand has reached the string.
    const step = key > reachString && key < 7 ? reachString : Math.round(key)
    if (detail && step !== key) {
        // The two GPU rows already describe pitch. For nearby archers also
        // interpolate in time, including across the two disjoint atlas ranges.
        const next = key < step ? step - 1 : step + 1
        detail.drawRow = start + atlasRow(low, next)
        detail.drawIncline = start + atlasRow(low + 1, next)
        detail.drawMix = Math.abs(key - step)
    }
    out.row = start + atlasRow(low, step)
    out.incline = start + atlasRow(low + 1, step)
    out.blend = Math.fround((pitch - pitches[low]!) / (pitches[low + 1]! - pitches[low]!))
}

// Pass in front of the shoulder on the way up and clear the quiver
// before coming forward. Use the same return arc on subsequent shots.
const quiver = point(31, 160, -16)
const reachOverShoulder = new T.CubicBezierCurve3(
    point(30, 76, 9), point(38, 105, 51), point(43, 169, 35), quiver,
)
const pickup = 0.56
const reachNock = 0.86

function bringArrowForward(string: T.Vector3, t: number) {
    return new T.CubicBezierCurve3(quiver, point(36, 177, 3), point(26, 148, 38), string).getPoint(t)
}

export function drawingElbow(frame: number, raise: number) {
    const step = frame % steps
    const outside = point(1, -0.22, -0.16)
    if (frame < 0) return point(0.46, -0.4, -1).lerp(outside, Math.min(1, raise * 2))
    const draw = step === 0 || step === 1 ? 1 : step === 2 ? 0.5 : Math.max(0, (step - 7) / (full - 7))
    return outside.lerp(point(1, -0.38, -0.36), draw)
}

export function bowPose(r: TroopRig, frame: number, raise = 0, swing = 0, lean = 0, run = false) {
    const grip = r.arms[0]!.hand,
        nock = r.arms[1]!.hand
    // The drawing arm hangs by the hip. Carry the stave fore-and-aft
    // beside the left leg and keep both ends tied to the relaxed string.
    if (frame < 0) {
        const ready = shotPose(r, reachString)
        const rotation = new T.Matrix4().makeRotationX(Math.PI / 2 - lean + 0.07 * swing)
        const q = new T.Quaternion().setFromRotationMatrix(rotation)
        rotation.makeRotationFromQuaternion(q.slerp(new T.Quaternion().setFromRotationMatrix(ready.rotation), raise))
        const origin = point(-35 * r.wide, (run ? 98 : 86) + 3 * swing ** 2, 8 - (run ? 12 : 7) * swing)
            .lerp(ready.grip, raise)
        origin.x -= 13 * Math.sin(Math.PI * raise)
        const rotate = (p: T.Vector3) => p.clone().sub(grip).applyMatrix4(rotation).add(origin)
        const string = rotate(nock.clone().add(point(0, 0, 35)))
        const hand = raise < pickup
            ? reachOverShoulder.getPoint(raise / pickup)
            : bringArrowForward(ready.string, reachNock * (raise - pickup) / (1 - pickup))
        return { grip: origin, hand, string, rotation, rotate, nocked: false, lift: 0, pull: 0 }
    }
    return shotPose(r, frame)
}

function shotPose(r: TroopRig, frame: number) {
    const grip = r.arms[0]!.hand, nock = r.arms[1]!.hand
    const step = frame % steps
    const lift = step <= 1 ? 1 : step < 5 ? (5 - step) / 4 : (step - 5) / (full - 5)
    const pitch = pitches[Math.floor(frame / steps)]!
    const tilt = 0.5 * (1 - lift) - pitch * lift - (step === 1 ? 0.055 : 0)
    const rotation = new T.Matrix4().makeRotationFromEuler(new T.Euler(tilt, -0.18 * (1 - lift), -0.37 * (1 - lift), 'YXZ'))
    // Anchor at the drawing cheek as the torso opens towards the shot.
    const cheek = r.goblin ? point(21, 148, 18) : point(15, 148, 10)
    const anchor = point(9, 148, 10).lerp(cheek, lift)
    const origin = grip.clone().sub(nock).applyMatrix4(rotation).add(anchor)
    const rotate = (p: T.Vector3) => p.clone().sub(grip).applyMatrix4(rotation).add(origin)
    const pull = step === 0 ? 1 : step < 7 ? 0 : (step - 7) / (full - 7)
    const string = rotate(nock.clone().add(point(0, 0, (1 - pull) * 35)))
    const hand = string.clone()
    if (step > 0 && step < 7) {
        if (step <= 3) hand.lerpVectors(cheek.add(point(4, -1, -5)), quiver, (step - 1) / 2)
        else hand.copy(bringArrowForward(string, reachNock * (step - 3) / (reachString - 3)))
    }
    return { grip: origin, hand, string, rotation, rotate, nocked: step >= 7, lift, pull }
}

// A steep shot can put the grip beyond a straight arm. Slide the bow
// back along the shaft, leaving a slight bend and the full-draw nock
// at the cheek. The relaxed string travels with the bow.
export function fitBowReach(r: TroopRig, pose: ReturnType<typeof bowPose>, torso: T.Matrix4) {
    const { shoulder, elbow, hand } = r.arms[0]!
    const reach = shoulder.distanceTo(elbow) + elbow.distanceTo(hand) - 1
    const offset = pose.grip.clone().sub(shoulder.clone().applyMatrix4(torso))
    const excess = offset.lengthSq() - reach * reach
    if (excess <= 0) return
    const axis = point(0, 0, 1).applyMatrix4(pose.rotation)
    const along = offset.dot(axis)
    const shift = Math.sqrt(Math.max(0, along * along - excess)) - along
    pose.grip.addScaledVector(axis, shift)
    pose.string.addScaledVector(axis, shift * (1 - pose.pull))
    if (pose.nocked) pose.hand.copy(pose.string)
}

export type Launch = NonNullable<Arrow['release']>

// Read the same half-precision nock and shaft as the GPU, including height,
// body width and interpolation. Only evaluated once per flying arrow.
export function bowSocket(data: Uint16Array, start: number, r: TroopRig, shot: Launch, base: number) {
    const rows = { row: 0, incline: 0, blend: 0 }
    aimRows(rows, start, shot.aim, 1, true)
    const element = (i: number) => {
        const read = (row: number) => T.DataUtils.fromHalfFloat(data[(row * bones + B.arrow) * 12 + i]!)
        const a = read(rows.row)
        return a + (read(rows.incline) - a) * rows.blend
    }
    const p = r.arms[1]!.hand.clone().multiplyScalar(r.scale)
    const component = (i: number) => p.x * element(i) + p.y * element(i + 1) + p.z * element(i + 2) + element(i + 3)
    const traits = packPose(troopSeed(shot.id), 0) / poseRows
    const build = point(1 + ((traits & 7) - 3) * 0.015, 1 + (((traits >> 3) & 7) - 3) * 0.01, 1)
    const turn = new T.Matrix4().makeRotationY(shot.heading)
    const nock = point(component(0), component(4), component(8)).multiply(build).applyMatrix4(turn).multiplyScalar(METER)
    nock.add(point(shot.x, base, shot.y))
    const axis = point(element(2), element(6), element(10)).multiply(build).applyMatrix4(turn)
    // The held arrow is 87 cm in bind space. The flying mesh spans -2.4 to +2.95.
    const scale = (axis.length() * 87 * r.scale * METER) / 5.35
    return { nock, axis: axis.normalize(), scale }
}

export const launchWidth = 0.32

// Join the visual launch to the original ballistic path with zero offset
// and zero derivative at the join. Keep impact, cover and flight time intact.
export function releaseArrow(
    socket: ReturnType<typeof bowSocket>,
    arrow: Arrow,
    t: number,
    start: number,
    position: T.Vector3,
    tangent: T.Vector3,
    size: T.Vector3,
) {
    const { nock, axis, scale } = socket
    const u = Math.min(1, t * 4)
    const fade = (1 - u) ** 2 * (1 + 2 * u)
    position.x += (nock.x + 2.4 * scale * axis.x - arrow.fromX) * fade
    position.y += (nock.y + 2.4 * scale * axis.y - start) * fade
    position.z += (nock.z + 2.4 * scale * axis.z - arrow.fromY) * fade
    tangent.lerp(axis, fade).normalize()
    // Match the narrow shaft in the hand before widening for visibility.
    const width = 1 + (scale * launchWidth - 1) * fade
    size.set(width, width, 1 + (scale - 1) * fade)
}
