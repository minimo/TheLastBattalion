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

export function bowFrame(row: number) {
    if (row >= 104 && row < 136) return row - 104 + 16
    return row >= 64 && row < 80 ? row - 64 : -1
}
function atlasRow(angle: number, step: number) {
    const index = angle * steps + step
    return index < 16 ? 64 + index : 104 + index - 16
}

export function aimRows(
    out: { row: number; incline: number; blend: number },
    start: number,
    aim: number,
    swing: number,
    loaded: boolean,
) {
    const pitch = Math.min(Math.PI / 2, Math.max(0, aim))
    const low = pitch <= pitches[1]! ? 0 : pitch <= pitches[2]! ? 1 : 2
    // The simulation starts the 0.7 s cycle at release, including the last shot.
    const step = Math.min(loaded ? full : 4, Math.max(0, Math.round((1 - swing / 0.7) * full)))
    out.row = start + atlasRow(low, step)
    out.incline = start + atlasRow(low + 1, step)
    out.blend = Math.fround((pitch - pitches[low]!) / (pitches[low + 1]! - pitches[low]!))
}

// The nock is the axis of elevation. Both fingertips meet it before release,
// then the string snaps forward while the drawing hand recoils to the cheek.
export function bowPose(r: TroopRig, frame: number) {
    const grip = r.arms[0]!.hand,
        nock = r.arms[1]!.hand
    const aiming = frame >= 0
    const step = aiming ? frame % steps : 4
    const lift = step <= 1 ? 1 : step < 5 ? (5 - step) / 4 : Math.min(1, (step - 5) / 5)
    const pitch = aiming ? pitches[Math.floor(frame / steps)]! : 0
    const tilt = 0.5 * (1 - lift) - pitch * lift - (step === 1 ? 0.055 : 0)
    const rotation = new T.Matrix4().makeRotationFromEuler(new T.Euler(tilt, -0.18 * (1 - lift), -0.37 * (1 - lift), 'YXZ'))
    const rotate = (p: T.Vector3) => p.clone().sub(nock).applyMatrix4(rotation).add(nock)
    const pull = step === 0 ? 1 : step < 7 ? 0 : (step - 7) / (full - 7)
    const string = rotate(nock.clone().add(point(0, 0, (1 - pull) * 35)))
    const hand = string.clone()
    if (aiming && step > 0 && step < 7) {
        const cheek = nock.clone().add(point(7, -1, -7))
        const quiver = point(29, 158, -16)
        if (step <= 3) hand.lerpVectors(cheek, quiver, (step - 1) / 2)
        else
            hand.lerpVectors(quiver, string, (step - 3) / 4).add(
                point(14, 5, 0).multiplyScalar(Math.sin((Math.PI * (step - 3)) / 4)),
            )
    }
    return { grip: rotate(grip), hand, string, rotation, rotate, nocked: aiming && step >= 7, lift }
}

export type Launch = NonNullable<Arrow['release']>

// Read the same half-precision nock and shaft as the GPU, including height,
// body width and interpolation. Only evaluated once per flying arrow.
export function bowSocket(data: Uint16Array, start: number, r: TroopRig, shot: Launch, base: number) {
    const rows = { row: 0, incline: 0, blend: 0 }
    aimRows(rows, start, shot.aim, 0, true)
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
