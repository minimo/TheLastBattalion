import { describe, expect, it } from 'vitest'
import * as T from 'three'
import { B, bones, lanceLength, lanceSlope, satchel, troops, rigs, type TroopRig } from './troopRig'
import { buildTroop } from './troopMesh'
import { poseOwners, troopStride } from './troopFall'
import { strideLength } from './troopGait'
import { METER } from '../../game/dimensions'
import { launchSocket, TroopMotion, troopPoses } from './troopMotion'
import { raiseFraction, releaseArrow } from './archery'
import type { Arrow, Soldier } from '../../types/game'

const atlas = troopPoses()
const rows = Float32Array.from(atlas.image.data!, T.DataUtils.fromHalfFloat)
const movement = new TroopMotion()
const soldier = (r: TroopRig, options: Partial<Soldier> = {}) =>
    ({
        owner: r.owner,
        type: r.type,
        id: 1,
        hp: 100,
        state: 'hold',
        vx: 0,
        vy: 0,
        gait: 0,
        aim: 0,
        arrows: 4,
        swing: 0,
        ...options,
    }) as Soldier
function transform(row: number, joint: number, p: T.Vector3) {
    const k = (row * bones + joint) * 12
    const value = (i: number) => p.x * rows[i]! + p.y * rows[i + 1]! + p.z * rows[i + 2]! + rows[i + 3]!
    return new T.Vector3(value(k), value(k + 4), value(k + 8))
}
describe('troop mesh and motion budgets', () => {
    it('keeps the atlas within WebGL2 limits and every transform finite', () => {
        expect(troops).toHaveLength(13)
        expect(new Set(troops.map((r) => r.id)).size).toBe(13)
        expect(atlas.image.height).toBeLessThanOrEqual(2048)
        expect(rows.every(Number.isFinite)).toBe(true)
    })
    for (const r of troops) {
        it(r.name + ' preserves both hands, silhouette, faction colour and grounded feet across all five ranges', () => {
            const { geometry: g, ranges } = buildTroop(r)
            const p = g.getAttribute('position'),
                joints = g.getAttribute('guardJoints'),
                uv = g.getAttribute('uv'),
                colors = g.getAttribute('color')
            const surface = g.getAttribute('guardSurface')
            const tint = new T.Color(r.human ? 0x254981 : 0x932f24)
            const limits = r.rider ? [8500, 5000, 2200, 700, 270] : [4600, 2700, 1050, 410, 160]
            expect(ranges).toHaveLength(5)
            expect(p.count).toBeLessThan(65536)
            expect(p.array.every(Number.isFinite)).toBe(true)
            expect(uv.count).toBe(p.count)
            expect(colors.count).toBe(p.count)
            expect(Math.max(...g.index!.array)).toBeLessThan(p.count)
            for (const [level, range] of ranges.entries()) {
                expect(range.count / 3).toBeLessThanOrEqual(limits[level]!)
                if (level) expect(range.count).toBeLessThan(ranges[level - 1]!.count)
                const ids = new Set(g.index!.array.slice(range.start, range.start + range.count))
                const used = new Set<number>()
                const soles = new Map<number, T.Vector3>()
                let staffHeight = Infinity
                let color = false,
                    coat = false,
                    top = 0,
                    reach = 0
                for (const i of ids) {
                    const j = joints.getX(i)
                    used.add(j)
                    if (j === B.head) top = Math.max(top, p.getY(i))
                    if (j === B.right + 2) reach = Math.max(reach, p.getZ(i))
                    if (r.pack && j === B.right + 2) {
                        const point = new T.Vector3().fromBufferAttribute(p, i)
                        for (let frame = 12; frame < 64; frame++) {
                            const row = r.id * (atlas.image.height / troops.length) + frame
                            staffHeight = Math.min(staffHeight, transform(row, j, point).y)
                        }
                    }
                    if (p.getY(i) === 0) soles.set(j, new T.Vector3().fromBufferAttribute(p, i))
                    if (j === B.mount && surface.getW(i)) coat = true
                    if (j === B.left + 2 && (r.pike || r.type === 'infantry') && (surface.getZ(i) || surface.getW(i)))
                        throw Error('Shield colour varies with ID')
                    const ratio = colors.getY(i) / tint.g
                    if (
                        surface.getZ(i) === 1 &&
                        ratio > 0.4 &&
                        ratio <= 1.01 &&
                        Math.abs(colors.getX(i) - tint.r * ratio) < 0.001 &&
                        Math.abs(colors.getZ(i) - tint.b * ratio) < 0.001
                    )
                        color = true
                }
                if (r.bow) for (const joint of [B.arrow, B.string, B.string + 1]) expect(used.has(joint)).toBe(true)
                if (r.pack) expect(used.has(B.parcel)).toBe(true)
                expect(used.has(r.hem)).toBe(true)
                if (r.pennant !== undefined) expect(used.has(r.pennant)).toBe(level !== 4)
                expect(coat).toBe(r.rider)
                if (r.pack) {
                    expect(Number.isFinite(staffHeight)).toBe(true)
                    expect(staffHeight).toBeGreaterThanOrEqual(-0.0005)
                }
                expect(color).toBe(true)
                expect(top).toBeCloseTo(r.height / 4, 1)
                expect(Math.max(...used)).toBeLessThan(bones)
                for (const b of [B.left, B.right, B.hip, B.hip + 3]) expect(used.has(b)).toBe(true)
                if (r.rider) for (const b of [B.mount, B.tail, B.muzzle]) expect(used.has(b)).toBe(true)
                if (r.type === 'cavalry' || r.pike) expect(reach).toBeGreaterThan(1.8)
                if (r.type === 'scout') expect(reach).toBeLessThan(1)
                expect(soles.size).toBe(r.rider ? 4 : 2)
                const list = [...soles.entries()]
                for (const run of [false, true]) {
                    const s = soldier(r, { moving: true, vy: run ? 18 : 6 })
                    const stride = strideLength(r.rider, run, r.scale)
                    const count = run ? 24 : 28
                    let lifted = false,
                        airborne = 0
                    const planted = list.map(() => 0)
                    let previous: T.Vector3[] = []
                    for (let i = 0; i <= count; i++) {
                        // Sample exactly one cycle, including the wrap back to frame zero.
                        s.gait = (i * stride) / count
                        movement.sample(r, s, 2)
                        const points = list.map(([j, v]) => transform(movement.row, j, v))
                        const ys = points.map((p) => p.y)
                        expect(Math.min(...ys)).toBeGreaterThan(-0.002)
                        if (Math.min(...ys) > 0.002) airborne++
                        if (Math.max(...ys) > 0.06) lifted = true
                        points.forEach((p, k) => {
                            const last = previous[k]
                            if (!last || Math.max(p.y, last.y) > 0.0005) return
                            // The foot stays on one patch of ground as the body advances.
                            expect(Math.abs(p.z - last.z + stride / (METER * count))).toBeLessThan(0.0005)
                            planted[k]!++
                        })
                        previous = points
                    }
                    expect(lifted).toBe(true)
                    expect(planted.every((n) => n === (r.rider ? (run ? 6 : 12) : run ? 8 : 14))).toBe(true)
                    if (run) expect(airborne).toBeGreaterThan(0)
                    else expect(airborne).toBe(0)
                }
            }
            g.dispose()
        })
    }
    it('keeps cloth attached through gait, contact and shared fall rows', () => {
        for (const r of troops) {
            const root = new T.Vector3(0, 94 + r.rise, r.pack ? 15 : -20).multiplyScalar(r.scale)
            const edge = root.clone().add(new T.Vector3(0, -0.32, 0))
            const distance = lanceLength(r.rider) - 28
            const pin = new T.Vector3(0, distance * lanceSlope(r.rider), distance)
                .add(r.arms[1]!.hand)
                .multiplyScalar(r.scale)
            let swing = 0
            for (let row = 0; row < poseOwners.length; row++) {
                if (poseOwners[row] !== r.id) continue
                const gap = (joint: number, parent: number, p: T.Vector3) =>
                    transform(row, joint, p).distanceTo(transform(row, parent, p))
                expect(gap(r.hem, B.chest, root)).toBeLessThan(0.004)
                if (r.pennant !== undefined) expect(gap(r.pennant, B.right + 2, pin)).toBeLessThan(0.005)
                const frame = row - r.id * troopStride
                if (frame >= 40 && frame < 64) swing = Math.max(swing, gap(r.hem, B.chest, edge))
            }
            expect(swing).toBeGreaterThan(0.06)
        }
    })
    it('rocks about the saddle and holds all four feet during a mounted thrust', () => {
        for (const r of troops.filter((rig) => rig.rider)) {
            const seat = new T.Vector3(0, 88 + r.rise, 0).multiplyScalar(r.scale)
            const withers = r.limbs[0]!.hip.clone().multiplyScalar(r.scale)
            const base = r.id * troopStride
            const pitch: number[] = []
            for (let row = base + 12; row < base + 64; row++) {
                const saddle = transform(row, B.mount, seat)
                expect(saddle.distanceTo(transform(row, B.chest, seat))).toBeLessThan(0.002)
                const shoulder = transform(row, B.mount, withers)
                expect(shoulder.distanceTo(transform(row, B.limb, withers))).toBeLessThan(0.002)
                pitch.push(shoulder.y - saddle.y)
            }
            expect(Math.max(...pitch) - Math.min(...pitch)).toBeGreaterThan(0.04)
            if (r.type === 'scout') continue
            for (let row = base + 64; row < base + 80; row++)
                for (const [i, leg] of r.limbs.entries()) {
                    const foot = leg.foot.clone().multiplyScalar(r.scale)
                    expect(transform(row, B.limb + 3 * i + 2, foot).distanceTo(foot)).toBeLessThan(0.001)
                }
        }
    })
    it.each([rigs.player.cavalry, rigs.cpu.cavalry])('$name carries the lance upright until combat', (r) => {
        const axis = new T.Vector3(0, lanceSlope(true), 1)
        const direction = (row: number) =>
            transform(row, B.right + 2, axis).sub(transform(row, B.right + 2, new T.Vector3())).normalize()
        for (let frame = 0; frame < 64; frame++)
            expect(direction(r.id * troopStride + frame).y).toBeGreaterThan(0.999)
        for (const vy of [0, 9, 20]) {
            const s = soldier(r, { moving: vy > 0, vy, state: 'fight', attackTimer: 1, weaponReady: 1 })
            const keys = vy === 0 ? 1 : vy === 9 ? 14 : 12
            for (let i = 0; i < keys; i++) {
                s.gait = i * strideLength(true, vy === 20, r.scale) / keys
                movement.sample(r, s, 0)
                expect(poseOwners[movement.row]).toBe(r.id)
                if (s.moving) expect(poseOwners[movement.incline]).toBe(r.id)
                expect(direction(movement.row).z).toBeGreaterThan(0.95)
            }
        }
        movement.sample(r, soldier(r, { state: 'fight', attackTimer: 1, weaponReady: 0.5 }), 0)
        const halfway = direction(movement.row).lerp(direction(movement.incline), movement.blend)
        expect(halfway.y).toBeGreaterThan(0.6)
        expect(halfway.z).toBeGreaterThan(0.5)
    })
    it('raises upright spears and horizontal bows into guard, nocking only after reaching the string', () => {
        for (const army of [rigs.player, rigs.cpu]) {
            const sample = (r: TroopRig, weaponReady: number, arrows = 1) => {
                const state = weaponReady ? 'fight' : 'hold'
                movement.sample(r, soldier(r, { state, weaponReady, arrows, attackTimer: 1 }), 0)
                const { row, incline, blend } = movement
                return (joint: number, p: T.Vector3) =>
                    transform(row, joint, p).lerp(transform(incline, joint, p), blend)
            }
            const spear = new T.Vector3(0, lanceSlope(false), 1)
            const up = new T.Vector3(0, 1, 0)
            const origin = new T.Vector3()
            const direction = (r: TroopRig, t: number, joint: number, axis: T.Vector3) => {
                const at = sample(r, t)
                return at(joint, axis).sub(at(joint, origin)).normalize()
            }
            expect(direction(army.pikeman, 0, B.right + 2, spear).y).toBeGreaterThan(0.999)
            const halfway = direction(army.pikeman, 0.5, B.right + 2, spear)
            expect(halfway.y).toBeGreaterThan(0.6)
            expect(halfway.z).toBeGreaterThan(0.4)
            expect(direction(army.pikeman, 1, B.right + 2, spear).z).toBeGreaterThan(0.95)
            expect(Math.abs(direction(army.archer, 0, B.left + 2, up).y)).toBeLessThan(0.1)
            expect(direction(army.archer, 1, B.left + 2, up).y).toBeGreaterThan(0.99)
            for (const [t, arrows, visible] of [[0, 1, false], [0.45, 1, false], [0.8, 1, true], [1, 0, false]] as const) {
                const at = sample(army.archer, t, arrows)
                expect(at(B.arrow, origin).distanceTo(at(B.arrow, up)) > 0.9).toBe(visible)
            }
        }
    })
    it('recovers the heel behind the hip and drives the opposite arm forward on foot', () => {
        for (const r of troops.filter((rig) => !rig.rider)) {
            const landing = (run: boolean) => {
                movement.sample(r, soldier(r, { moving: true, vy: run ? 15 : 6 }), 0)
                const at = (bone: number, p: T.Vector3) =>
                    transform(movement.row, bone, p.clone().multiplyScalar(r.scale)).divideScalar(r.scale)
                const foot = at(B.hip + 5, r.legs[1]!.ankle)
                const hand = at(B.right + 2, r.arms[1]!.hand)
                const hip = at(B.hip + 3, r.legs[1]!.hip)
                expect(foot.z).toBeLessThan(hip.z)
                expect(hand.z).toBeGreaterThan(hip.z)
                return { foot, hand }
            }
            const walk = landing(false), run = landing(true)
            expect(run.foot.y - walk.foot.y).toBeGreaterThan(12)
            if (r.bow) expect(run.hand.y - walk.hand.y).toBeGreaterThan(30)
        }
    })
    it('keeps melee weapons raised when closing a gap without swapping the planted foot', () => {
        for (const rig of [rigs.player.pikeman, rigs.cpu.pikeman, rigs.cpu.infantry]) {
            for (const run of [false, true]) {
                const s = soldier(rig, { moving: true, state: 'fight', vy: run ? 15 : 6 })
                const keys = run ? 12 : 14
                for (let i = 0; i < keys; i++) {
                    s.gait = i * strideLength(false, run, rig.scale) / keys
                    s.weaponReady = 0
                    movement.sample(rig, s, 0)
                    const march = movement.row
                    s.weaponReady = 1
                    movement.sample(rig, s, 0)
                    const combat = movement.row
                    expect(poseOwners[combat]).toBe(rig.id)
                    expect(poseOwners[movement.incline]).toBe(rig.id)
                    const hand = rig.arms[1]!.hand.clone().multiplyScalar(rig.scale)
                    expect(transform(combat, B.right + 2, hand).y).toBeGreaterThan(transform(march, B.right + 2, hand).y)
                    for (const [j, leg] of rig.legs.entries()) {
                        const ankle = leg.ankle.clone().multiplyScalar(rig.scale)
                        const bone = B.hip + 3 * j + 2
                        expect(transform(combat, bone, ankle)).toEqual(transform(march, bone, ankle))
                    }
                }
            }
        }
    })
    it('winds up before damage and plants the leading foot before contact', () => {
        for (const r of troops.filter(
            (r) => r.pike || r.type === 'infantry' || r.type === 'engineer' || r.type === 'cavalry',
        )) {
            const hand = r.arms[1]!.hand.clone().multiplyScalar(r.scale)
            const sample = (swing: number, attackTimer = 1) => {
                movement.sample(r, soldier(r, { state: 'fight', swing, attackTimer }), 1)
                return transform(movement.row, B.right + 2, hand).z
            }
            const rest = sample(0)
            expect(sample(0, 0.12)).toBeLessThan(rest)
            if (!r.rider) {
                expect(transform(movement.row, B.hip + 2, new T.Vector3()).y).toBeGreaterThan(0.03)
                expect(transform(movement.row, B.hip + 5, new T.Vector3()).y).toBeCloseTo(0)
            }
            const impact = sample(0.45)
            expect(impact).toBeGreaterThan(rest + 0.15)
            const recovery = movement.row + 1
            const grip = transform(recovery, B.right + 2, hand)
            expect(grip.distanceTo(transform(recovery, B.right + 1, hand))).toBeLessThan(0.002)
            expect(grip.z).toBeLessThan(impact - 0.015)
            const planted = transform(movement.row, B.hip + 2, new T.Vector3())
            expect(planted.y).toBeCloseTo(0)
            expect(sample(0.315)).toBeLessThan(impact)
            expect(transform(movement.row, B.hip + 2, new T.Vector3()).distanceTo(planted)).toBeLessThan(0.001)
            expect(sample(0.001)).toBeCloseTo(rest, 2)
        }
    })
    it.each([rigs.player.archer, rigs.cpu.archer])('$name keeps the drawing elbow outside through pickup, draw and reload', (r) => {
        for (const aim of [0, 0.55, 1.08, Math.PI / 2]) {
            let previous: T.Quaternion | undefined
            const check = (weaponReady: number, swing = 0) => {
                const s = soldier(r, { state: weaponReady ? 'fight' : 'hold', aim, weaponReady, swing })
                movement.sample(r, s, 0)
                const { row, incline, blend } = movement
                const at = (joint: number, p: T.Vector3) => {
                    const bind = p.clone().multiplyScalar(r.scale)
                    return transform(row, joint, bind).lerp(transform(incline, joint, bind), blend)
                }
                for (const [i, { shoulder, elbow, hand }] of r.arms.entries()) {
                    const bone = i ? B.right : B.left
                    const root = at(B.chest, shoulder), mid = at(bone, elbow), palm = at(bone + 2, hand)
                    if (i) expect(mid.x).toBeGreaterThan(root.x)
                    expect(root.distanceTo(mid)).toBeCloseTo(shoulder.distanceTo(elbow) * r.scale, 2)
                    expect(mid.distanceTo(palm)).toBeCloseTo(elbow.distanceTo(hand) * r.scale, 2)
                }
                // A sleeve can spin even when both joint positions look correct.
                const index = ((blend > 0.5 ? incline : row) * bones + B.right) * 12
                const m = new T.Matrix4().fromArray([...rows.slice(index, index + 12), 0, 0, 0, 1]).transpose()
                const rotation = new T.Quaternion().setFromRotationMatrix(m).normalize()
                if (previous) expect(previous.angleTo(rotation)).toBeLessThan(Math.PI / 4)
                previous = rotation
            }
            for (let i = 0; i < 11; i++) check(raiseFraction * i / 11)
            for (let i = 6; i <= 11; i++) check(i / 11)
            for (let i = 0; i <= 11; i++) check(1, 0.7 * (1 - i / 11))
        }
    })
    it('keeps the nock, fingers, both strings and projectile together through high and low releases', () => {
        for (const r of [rigs.player.archer, rigs.cpu.archer]) {
            const nock = r.arms[1]!.hand.clone().multiplyScalar(r.scale)
            const tip = nock.clone().add(new T.Vector3(0, 0, 87 * r.scale))
            for (const aim of [0, 0.3, 0.55, 0.83, 1.08, 1.4, Math.PI / 2]) {
                const s = soldier(r, { state: 'fight', aim, x: 7, y: 12, heading: 1.2 })
                movement.sample(r, s, 3)
                const sample = (joint: number, p = nock) =>
                    transform(movement.row, joint, p).lerp(transform(movement.incline, joint, p), movement.blend)
                const tail = sample(B.arrow)
                for (const joint of [B.right + 2, B.string, B.string + 1])
                    expect(sample(joint).distanceTo(tail)).toBeLessThan(0.0015)
                const world = (p: T.Vector3) =>
                    p
                        .clone()
                        .applyAxisAngle(new T.Vector3(0, 1, 0), s.heading)
                        .multiplyScalar(METER)
                        .add(new T.Vector3(s.x, 3, s.y))
                const socket = launchSocket(r, s, 3)
                const arrow = { fromX: 9, fromY: 15 } as Arrow
                const position = new T.Vector3(9, 8, 15),
                    tangent = new T.Vector3(0, 0, 1),
                    size = new T.Vector3()
                releaseArrow(socket, arrow, 0, 8, position, tangent, size)
                expect(
                    position
                        .clone()
                        .addScaledVector(tangent, -2.4 * size.z)
                        .distanceTo(world(tail)),
                ).toBeLessThan(1e-5)
                expect(
                    position
                        .clone()
                        .addScaledVector(tangent, 2.95 * size.z)
                        .distanceTo(world(sample(B.arrow, tip))),
                ).toBeLessThan(1e-5)
                expect(Math.abs(Math.asin(tangent.y) - aim)).toBeLessThan(0.004)
                const original = position.clone()
                releaseArrow(socket, arrow, 0.25, 8, position, tangent, size)
                expect(position).toEqual(original)
                expect(size.toArray()).toEqual([1, 1, 1])
                s.arrows = 0
                s.swing = 0.7
                movement.sample(r, s, 3.01)
                expect(sample(B.arrow, tip)).toEqual(sample(B.arrow))
                expect(sample(B.string).distanceTo(tail)).toBeLessThan(0.0015)
            }
        }
    })
    it('keeps the parcel in the passing hand and uses different hammer arcs for repair and demolition', () => {
        for (const army of [rigs.player, rigs.cpu]) {
            const r = army.supply
            const bag = satchel().multiplyScalar(r.scale)
            const grip = r.arms[0]!.hand.clone().multiplyScalar(r.scale)
            const s = soldier(r, { task: 'deliver', deliveryStart: 10 })
            for (let i = 3; i <= 10; i++) {
                movement.sample(r, s, 10 + (i + 0.5) / 10)
                const parcel = transform(movement.row, B.parcel, bag)
                const hand = transform(movement.row, B.left + 2, grip)
                expect(parcel.distanceTo(hand)).toBeCloseTo(8 * r.scale, 2)
                if (i === 9) expect(parcel.z).toBeGreaterThan(60 * r.scale)
            }
            movement.sample(r, s, 11.2)
            expect(transform(movement.row, B.parcel, bag)).toEqual(transform(movement.row, B.parcel, grip))
            s.moving = true
            movement.sample(r, s, 11.3)
            expect(movement.travelling).toBe(true)
            const engineer = army.engineer
            const head = engineer.arms[1]!.hand.clone()
                .add(new T.Vector3(0, 38, 10.64))
                .multiplyScalar(engineer.scale)
            const strike = (task: Soldier['task'], swing: number) => {
                movement.sample(engineer, soldier(engineer, { task, swing, attackTimer: 0.12 }), 1)
                return transform(movement.row, B.right + 2, head)
            }
            expect(strike('build', 0).distanceTo(strike('demolish', 0))).toBeGreaterThan(0.15)
            expect(strike('demolish', 0.45).y).toBeLessThan(strike('build', 0.45).y)
        }
    })
    it('shortens crowded swings, varies recovery and keeps contact at the same simulation time', () => {
        for (const r of troops.filter((r) => r.pike || r.type === 'infantry' || r.type === 'cavalry')) {
            const hand = r.arms[1]!.hand.clone().multiplyScalar(r.scale)
            const sample = (crowding: number, offset: number, swing = 0.45) => {
                movement.sample(r, soldier(r, { swing, crowding }), 1, false, offset)
                return transform(movement.row, B.right + 2, hand)
            }
            expect(sample(1, 0).z).toBeLessThan(sample(0, 0).z - 0.08)
            expect(sample(1, 0)).toEqual(sample(1, 0.9))
            // Quantized poses can coincide at individual instants.
            const recovery = (offset: number) => Array.from({ length: 26 }, (_, i) => sample(1, offset, (26 - i) / 60))
            expect(recovery(0)).not.toEqual(recovery(0.9))
        }
    })
    it('turns away from the hit side and raises shields only on guarded hits', () => {
        for (const r of troops) {
            for (const time of [2, 2.35]) {
                const endpoint = (side: number) => {
                    movement.sample(r, soldier(r, { impact: { side, time: 2, shield: false } }), time)
                    expect(poseOwners[movement.row]).toBe(r.id)
                    return movement.row
                }
                expect(endpoint(-1)).toBe(endpoint(1))
            }
            const sample = (side: number, shield = false) => {
                movement.sample(r, soldier(r, { impact: { side, time: 2, shield } }), 2.1)
                return transform(movement.row, B.head, r.neck.clone().multiplyScalar(r.scale))
            }
            expect(sample(1).x).toBeLessThan(sample(-1).x)
            if (r.pike || r.type === 'infantry') expect(sample(1, true)).not.toEqual(sample(1))
            else expect(sample(1, true)).toEqual(sample(1))
        }
    })
    it('preserves phase at gait changes and does not toggle on speed jitter', () => {
        for (const rig of troops) {
            const gait = strideLength(rig.rider, false, rig.scale) * 57.25
            const s = soldier(rig, { moving: true, gait, vy: 6 })
            const sample = (vy: number) => {
                s.vy = vy
                movement.sample(rig, s, 1)
                return movement.row + movement.blend - rig.id * (atlas.image.height / troops.length)
            }
            expect(sample(6)).toBeCloseTo(12 + 28 / 4)
            expect(sample(18)).toBeCloseTo(40 + 24 / 4)
            expect(sample(rig.rider ? 12 : 9)).toBeCloseTo(40 + 24 / 4)
            expect(sample(6)).toBeCloseTo(12 + 28 / 4)
        }
    })
    it('nocks only with ammunition, blends the aim angle, releases, and holds the fall', () => {
        const r = rigs.cpu.archer,
            s = soldier(r, { state: 'fight', aim: 0.3 })
        const length = () => {
            movement.sample(r, s, 2)
            const a = transform(movement.row, B.arrow, new T.Vector3())
            return a.distanceTo(transform(movement.row, B.arrow, new T.Vector3(0, 0, 1)))
        }
        expect(length()).toBeCloseTo(1)
        expect(movement.blend).toBeCloseTo(0.3 / 0.55)
        s.swing = 0.7
        expect(length()).toBe(0)
        s.arrows = 0
        s.swing = 0
        expect(length()).toBe(0)
        s.state = 'dead'
        s.deathTime = 1
        movement.sample(r, s, 2.5)
        const fall = movement.row
        movement.sample(r, s, 3)
        expect(movement.row).toBe(fall)
    })
})

// Match chromaticity independently of the cavity shade.
function matches(color: T.BufferAttribute | T.InterleavedBufferAttribute, id: number, base: T.Color) {
    const shade = color.getZ(id) / base.b
    return (
        shade > 0.25 &&
        shade < 1.01 &&
        Math.abs(color.getX(id) - shade * base.r) < 0.001 &&
        Math.abs(color.getY(id) - shade * base.g) < 0.001
    )
}

// Before U10.1-A. Each body (including its equipment and mount) must fit
// its own old draw range even if the mix of soldiers changes.
const humanBudgets = {
    pikeman: [3877, 2309, 823, 337, 123],
    archer: [2948, 2028, 762, 338, 130],
    supply: [2938, 2006, 748, 316, 120],
    engineer: [3088, 1892, 670, 308, 130],
    cavalry: [6522, 3818, 1832, 578, 250],
    scout: [6118, 3914, 1764, 560, 240],
}
describe('human equipment through all five draw ranges', () => {
    for (const r of troops) {
        if (!r.human || r.type === 'infantry') continue
        const limits = humanBudgets[r.type]
        it(r.name + ' keeps its headgear, face covering and profile within budget', () => {
            const { geometry: g, ranges } = buildTroop(r)
            const position = g.getAttribute('position')
            const color = g.getAttribute('color')
            const joints = g.getAttribute('guardJoints')
            const normal = g.getAttribute('normal')
            const metal = r.pike || r.type === 'cavalry'
            const hood = !metal && r.type !== 'engineer'
            const crown = new T.Color(hood ? 0x203766 : 0x8293a2)
            const chin = new T.Color(metal ? 0x475463 : r.bow ? 0x203766 : 0x2e2529)
            const eyes = new T.Color(metal ? 0x13151b : 0xad7350)
            for (const [level, range] of ranges.entries()) {
                expect(range.count / 3).toBeLessThanOrEqual(limits[level]!)
                const ids = new Set(g.index!.array.slice(range.start, range.start + range.count))
                let top = false,
                    lower = false,
                    upper = false,
                    forward = 0
                for (const id of ids) {
                    if (joints.getX(id) !== B.head) continue
                    const y = position.getY(id) / r.scale - r.rise
                    const z = position.getZ(id) / r.scale - r.lean - 4
                    forward = Math.max(forward, z)
                    if (y > 171 && matches(color, id, crown)) top = true
                    if (normal.getZ(id) < 0.15 || z < 11) continue
                    if (y < 149 && matches(color, id, chin)) lower = true
                    if (y > 153 && y < 163 && matches(color, id, eyes)) upper = true
                }
                expect({ level, top, lower, upper }).toEqual({ level, top: true, lower: true, upper: true })
                expect(forward).toBeGreaterThanOrEqual(13.9)
                expect(forward).toBeLessThan(19)
            }
            g.dispose()
        })
    }
})

// U10.1-B. Test parts on their own joints: a shoulder spike or a wolf's
// teeth must not be mistaken for the rider's horns or lower canines.
const demonBudgets = {
    infantry: [4306, 2338, 836, 364, 147],
    pikeman: [4355, 2579, 937, 369, 132],
    archer: [3014, 2078, 796, 366, 135],
    supply: [3008, 2048, 794, 344, 125],
    engineer: [3222, 1982, 748, 340, 139],
    cavalry: [8000, 4796, 2050, 610, 259],
    scout: [7204, 4676, 1922, 588, 245],
}
describe('demon silhouettes across all five draw ranges', () => {
    for (const r of troops) {
        if (r.human) continue
        it(r.name + ' keeps paired tusks, horns or ears, headgear and shield within budget', () => {
            const { geometry: g, ranges } = buildTroop(r)
            const p = g.getAttribute('position'),
                color = g.getAttribute('color'),
                joints = g.getAttribute('guardJoints')
            const hood = r.goblin || r.type === 'scout'
            const crown = new T.Color(hood ? 0x591e25 : 0x475463)
            const skin = new T.Color(r.goblin ? 0x718150 : 0x777344)
            const ivory = new T.Color(0xdecba2)
            const wine = new T.Color(0x591e25)
            for (const [level, range] of ranges.entries()) {
                expect(range.count / 3).toBeLessThanOrEqual(demonBudgets[r.type][level]!)
                const ids = new Set(g.index!.array.slice(range.start, range.start + range.count))
                const tusks = new Set<number>(),
                    silhouette = new Set<number>()
                let top = false,
                    chin = false,
                    shield = false,
                    device = false
                for (const id of ids) {
                    const joint = joints.getX(id)
                    if (joint === B.left + 2 && p.getZ(id) > 40 * r.scale) {
                        if (matches(color, id, wine)) shield = true
                        if (matches(color, id, ivory)) device = true
                    }
                    if (joint !== B.head) continue
                    const x = p.getX(id) / r.scale
                    const y = p.getY(id) / r.scale - r.rise
                    const z = p.getZ(id) / r.scale - r.lean - 5
                    if (y > 171 && matches(color, id, crown)) top = true
                    if (y < 146 && z > 13 && matches(color, id, skin)) chin = true
                    if (Math.abs(x) > 4 && z > 17 && Math.abs(y - (r.orc ? 153 : 149)) < 0.5 && matches(color, id, ivory))
                        tusks.add(Math.sign(x))
                    if (hood) {
                        if (Math.abs(x) > (r.goblin ? 30 : 21) && y > (r.goblin ? 167 : 158) && matches(color, id, skin))
                            silhouette.add(Math.sign(x))
                    } else if (Math.abs(x) > 20 && y > 177 && matches(color, id, ivory)) silhouette.add(Math.sign(x))
                }
                expect({ level, top, chin, tusks: tusks.size, silhouette: silhouette.size }).toEqual({
                    level,
                    top: true,
                    chin: true,
                    tusks: 2,
                    silhouette: 2,
                })
                if (r.pike || r.type === 'infantry') expect({ shield, device }).toEqual({ shield: true, device: true })
            }
            g.dispose()
        })
    }
})

// Before U10.1-C, including both the rider and the animal.
const riderBudgets = {
    player: { cavalry: [5850, 3794, 1752, 548, 248], scout: [5794, 3790, 1756, 538, 238] },
    cpu: { cavalry: [7302, 4754, 1914, 539, 254], scout: [6872, 4552, 1804, 517, 244] },
}
describe('mounted silhouettes and tack', () => {
    for (const owner of ['player', 'cpu'] as const)
        for (const type of ['cavalry', 'scout'] as const) {
            const rig = rigs[owner][type]
            it(rig.name + ' preserves ears, nose, tail, saddle cloth and rein anchors across LODs', () => {
                const { geometry: g, ranges } = buildTroop(rig)
                const p = g.getAttribute('position'),
                    j = g.getAttribute('guardJoints'),
                    color = g.getAttribute('color')
                const cloth = new T.Color(rig.wolf ? 0x932f24 : 0x254981)
                const coat = new T.Color(rig.wolf ? 0x46434a : 0x754434)
                const iron = new T.Color(0x475463)
                const nose = new T.Color(rig.wolf ? 0x23242d : 0x2e2529)
                for (const [level, range] of ranges.entries()) {
                    expect(range.count / 3).toBeLessThanOrEqual(riderBudgets[owner][type][level]!)
                    const indices = g.index!.array.slice(range.start, range.start + range.count)
                    const ears = new Set<number>(),
                        pad = new Set<number>()
                    let muzzle = false,
                        body = false,
                        tail = false
                    const soles = [Infinity, Infinity]
                    const treads = [new Set<number>(), new Set<number>()]
                    for (const id of new Set(indices)) {
                        const bone = j.getX(id)
                        const x = p.getX(id) / rig.scale,
                            y = p.getY(id) / rig.scale,
                            z = p.getZ(id) / rig.scale
                        if (level <= 2) {
                            const side = x < 0 ? 0 : 1
                            if (bone === B.hip + side * 3 + 2) soles[side] = Math.min(soles[side]!, y)
                            if (bone === B.mount && matches(color, id, iron)) {
                                const ankle = rig.legs[side]!.ankle
                                const dx = x - ankle.x
                                if (
                                    Math.abs(Math.abs(dx) - 9) < 1 &&
                                    Math.abs(y - ankle.y + 9) < 2 &&
                                    Math.abs(z - ankle.z - 11) < 2
                                )
                                    treads[side]!.add(Math.sign(dx))
                            }
                        }
                        if (bone === B.muzzle && y > (rig.wolf ? 191 : 213)) ears.add(Math.sign(x))
                        if (bone === B.muzzle && z > (rig.wolf ? 143 : 131) && matches(color, id, nose)) muzzle = true
                        if (bone === B.tail && z < (rig.wolf ? -155 : -105)) tail = true
                        if (bone === B.mount && matches(color, id, coat)) body = true
                        if (bone === B.mount && z < 0 && y < 110 && matches(color, id, cloth)) pad.add(Math.sign(x))
                    }
                    expect({ level, ears: ears.size, pad: pad.size, muzzle, tail, body }).toEqual({
                        level,
                        ears: 2,
                        pad: 2,
                        muzzle: true,
                        tail: true,
                        body: true,
                    })
                    if (level <= 2)
                        for (const [side, leg] of rig.legs.entries()) {
                            expect(soles[side]).toBeCloseTo(leg.ankle.y - 9, 3)
                            expect(treads[side]!.size).toBe(2)
                        }
                    // Find the mixed-joint faces. No other geometry should bridge
                    // the rider and mount. A lancer holds both reins in the left hand.
                    const ends = new Map<number, Set<number>>()
                    for (let i = 0; i < indices.length; i += 3) {
                        const ids = [indices[i]!, indices[i + 1]!, indices[i + 2]!]
                        if (!ids.some((id) => j.getX(id) === B.mount)) continue
                        for (const id of ids) {
                            const joint = j.getX(id)
                            if (joint === B.mount) continue
                            if (!ends.has(joint)) ends.set(joint, new Set())
                            ends.get(joint)!.add(id)
                        }
                    }
                    if (level === 4) {
                        expect(ends.size).toBe(0)
                        continue
                    }
                    const expected = type === 'scout' ? [B.muzzle, B.left + 2, B.right + 2] : [B.muzzle, B.left + 2]
                    expect(new Set(ends.keys())).toEqual(new Set(expected))
                    const bits = new Set<number>()
                    for (const [joint, ids] of ends) {
                        for (const id of ids) {
                            const point = new T.Vector3().fromBufferAttribute(p, id).divideScalar(rig.scale)
                            if (joint === B.muzzle) {
                                expect(point.z).toBeGreaterThan(108)
                                bits.add(Math.sign(point.x))
                            } else {
                                const grip = rig.arms[joint === B.left + 2 ? 0 : 1]!.hand
                                expect(point.distanceTo(grip)).toBeLessThan(1.2)
                            }
                        }
                    }
                    expect(bits.size).toBe(2)
                }
                g.dispose()
            })
            it(rig.name + ' keeps both boots in the stirrups while the torso moves', () => {
                // Include this rider's keys in the shared fall storage.
                for (let row = 0; row < atlas.image.height; row++) {
                    if (poseOwners[row] !== rig.id) continue
                    for (const [side, leg] of rig.legs.entries()) {
                        const ankle = leg.ankle.clone().multiplyScalar(rig.scale)
                        const boot = B.hip + side * 3 + 2
                        expect(transform(row, boot, ankle).distanceTo(transform(row, B.mount, ankle))).toBeLessThan(0.001)
                    }
                }
            })
        }
})
