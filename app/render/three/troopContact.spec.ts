import { describe, expect, it } from 'vitest'
import { createArmyRenderer } from './army'
import { DataUtils, Matrix4, Vector3, DirectionalLight, PerspectiveCamera, Scene } from 'three'
import { METER } from '../../game/dimensions'
import type { Soldier } from '../../types/game'
import { ContactPoses, contactLimit } from './troopContact'
import { GuardMotion } from './guard'
import { createGuardCore } from './guardModel'
import { segment } from './troopJoints'
import { troopPoses, TroopMotion } from './troopMotion'
import { B, bones, rigs, staffTip, type TroopRig } from './troopRig'
import { packPose, poseRows, troopSeed } from './troopVariation'

const guard = createGuardCore()
const poses = troopPoses()
const soldier = (id: number) =>
    ({ id, x: 0, y: 0, heading: 0, hp: 100, state: 'advance', moving: true, vx: 0, vy: 6, gait: 0 }) as Soldier

describe('nearby foot contact', () => {
    it('maps each bind segment onto its solved endpoints without overwriting earlier limbs', () => {
        const a = new Vector3(-0.1, 0.86, 0.04),
            b = new Vector3(0.15, 0.48, 0.2)
        const start = new Vector3(0.11, 0.82, 0.07),
            end = new Vector3(-0.29, 0.47, -0.1)
        const saved = segment(a, b, start, end)
        const out = new Matrix4()
        for (const goal of [a.clone().sub(b).add(start), end, start]) {
            expect(segment(a, b, start, goal, out)).toBe(out)
            expect(a.clone().applyMatrix4(out).distanceTo(start)).toBeLessThan(1e-12)
            expect(b.clone().applyMatrix4(out).distanceTo(goal)).toBeLessThan(1e-12)
        }
        expect(a.clone().applyMatrix4(saved).distanceTo(start)).toBeLessThan(1e-12)
        expect(b.clone().applyMatrix4(saved).distanceTo(end)).toBeLessThan(1e-12)
    })

    it('clears unused mount and bow matrices when different rigs share a contact row', () => {
        const atlas = troopPoses(),
            first = atlas.image.height
        const solver = new ContactPoses(atlas),
            motion = new TroopMotion()
        const size = atlas.image.width * 4
        const surface = (x: number, z: number) => -0.11 * x + 0.19 * z
        const sample = (rig: TroopRig, weight: number) => {
            solver.begin()
            const s = soldier(1)
            s.gait = 0.71
            motion.sample(rig, s, 0)
            solver.adjust(rig, s, 0, surface, 0, motion, weight, true)
            expect(motion.row).toBe(first)
            return atlas.image.data!.slice(first * size, (first + 1) * size)
        }
        try {
            for (const weight of [1, 0.37]) {
                const rider = sample(rigs.cpu.cavalry, weight)
                expect(rider[B.limb * 12]).not.toBe(0)
                const archer = sample(rigs.player.archer, weight)
                expect(archer[B.string * 12]).not.toBe(0)
                const foot = sample(rigs.player.pikeman, weight)
                expect(solver.shadowChanged).toBe(true)
                // These former spare slots now carry cloth and the spear flag.
                expect(archer[rigs.player.archer.hem * 12]).not.toBe(0)
                expect(foot[rigs.player.pikeman.hem * 12]).not.toBe(0)
                expect(foot[rigs.player.pikeman.pennant! * 12]).not.toBe(0)
                for (const [row, from] of [
                    [archer, B.mount + 1],
                    [foot, B.arrow + 2],
                ] as const) {
                    const offset = row[from * 12 + 7]!
                    for (let bone = from; bone < bones; bone++) {
                        const matrix = row.slice(bone * 12, (bone + 1) * 12)
                        expect(Array.from(matrix)).toEqual([0, 0, 0, 0, 0, 0, 0, offset, 0, 0, 0, 0])
                    }
                }
                expect(sample(rigs.player.pikeman, weight)).toEqual(foot)
                expect(solver.bytes).toBe(0)
                expect(solver.shadowChanged).toBe(false)
                expect(sample(rigs.cpu.cavalry, weight)).toEqual(rider)
            }
        } finally {
            atlas.dispose()
        }
    })

    it('keeps the guard helmet steady through foot plants, swing and wraparound on grades', () => {
        const core = createGuardCore()
        const contact = new ContactPoses(core.poses)
        const { data, width } = core.poses.image
        // Follow a point on the helmet at approximately 120 Hz, including
        // interpolated frames that did not need a temporary contact row.
        function helmet(row: number) {
            const base = Math.floor(row)
            const at = (offset: number) => {
                const read = (r: number) => DataUtils.fromHalfFloat(data![r * width * 4 + 4 * 12 + offset]!)
                return read(base) + (row - base) * (read(base + 1) - read(base))
            }
            return -0.03 * at(4) + 1.65 * at(5) + 0.09 * at(6) + at(7)
        }
        for (const [speed, stride] of [
            [6, 4.96],
            [15, 7.8],
        ] as const)
            for (const degrees of [0, 5, -5, 10, -10, 28, -28]) {
                const grade = Math.tan((degrees * Math.PI) / 180)
                const surface = (_: number, z: number) => grade * z
                const motion = new GuardMotion()
                const s = soldier(1)
                s.vy = speed
                const ticks = Math.round((120 * stride) / speed)
                let prev = 0,
                    velocity = 0
                for (let i = 0; i <= ticks * 2; i++) {
                    s.y = s.gait = (i * stride) / ticks
                    const t = s.gait / speed
                    motion.sample(core.clips, s, t, surface)
                    contact.begin()
                    contact.adjust(rigs.player.infantry, s, t, surface, 0, motion, 1, true)
                    const y = helmet(motion.row) * (1 - motion.blend) + helmet(motion.incline) * motion.blend
                    const delta = y - prev
                    if (i > 0) expect(Math.abs(delta)).toBeLessThan(0.012)
                    if (i > 1) expect(Math.abs(delta - velocity)).toBeLessThan(0.006)
                    prev = y
                    velocity = delta
                }
            }
        core.dispose()
    })

    it('pins a planted foot through a turn on a compound slope, including scaled soldiers and mounts', () => {
        const surface = (x: number, z: number) => 0.12 * x - 0.15 * z
        const contact = new ContactPoses(poses),
            heavy = new ContactPoses(guard.poses)
        for (const rig of [...Object.values(rigs.player), ...Object.values(rigs.cpu)]) {
            const isGuard = rig.id === -1
            const solver = isGuard ? heavy : contact
            const texture = isGuard ? guard.poses : poses
            const bone = isGuard ? 16 : (rig.rider ? B.limb : B.hip) + 2
            const foot = isGuard
                ? new Vector3(-0.16, 0, 0.17)
                : (rig.rider ? rig.limbs[0]!.foot : rig.legs[0]!.ankle).clone().multiplyScalar(rig.scale).setY(0)
            for (const id of [1, 15, 37]) {
                const seed = troopSeed(id),
                    traits = packPose(seed, 0) / poseRows
                const sx = 1 + ((traits & 7) - 3) * 0.015,
                    sy = 1 + (((traits >> 3) & 7) - 3) * 0.01
                const s = soldier(id)
                const motion = new TroopMotion(),
                    shield = new GuardMotion()
                const sample = isGuard ? shield : motion
                let start: Vector3 | undefined
                for (let i = 0; i < 12; i++) {
                    solver.begin()
                    const d = i * 0.1,
                        a = d / (METER * 2)
                    s.heading = a
                    s.x = (1 - Math.cos(a)) * METER * 2
                    s.y = Math.sin(a) * METER * 2
                    s.gait = d
                    if (isGuard) shield.sample(guard.clips, s, i / 60, surface)
                    else motion.sample(rig, s, i / 60)
                    solver.adjust(rig, s, i / 60, surface, seed, sample, 1, true)
                    const { width, data } = texture.image
                    const at = (k: number) => DataUtils.fromHalfFloat(data![width * 4 * sample.row + bone * 12 + k]!)
                    const p = (v: Vector3) => {
                        const f = (k: number) => at(k) * v.x + at(k + 1) * v.y + at(k + 2) * v.z + at(k + 3)
                        return new Vector3(f(0) * sx, f(4) * sy, f(8))
                            .multiplyScalar(METER)
                            .applyAxisAngle(new Vector3(0, 1, 0), a)
                            .add(new Vector3(s.x, surface(s.x, s.y), s.y))
                    }
                    const center = p(foot)
                    start ??= center
                    expect(center.distanceTo(start) / METER).toBeLessThan(0.001)
                    for (const point of [center, p(foot.clone().add(new Vector3(0.045, 0, 0.13)))])
                        expect(Math.abs(point.y - surface(point.x, point.z)) / METER).toBeLessThan(0.001)
                }
            }
        }
    })
    it('keeps both supply staffs above the slope and attached to the forearm', () => {
        const atlas = troopPoses(),
            solver = new ContactPoses(atlas),
            motion = new TroopMotion()
        for (const rig of [rigs.player.supply, rigs.cpu.supply])
            for (const speed of [6, 15]) {
                const s = soldier(1)
                s.vy = speed
                const surface = (x: number, z: number) => 0.1 * x + 0.18 * z
                for (let i = 0; i < 90; i++) {
                    solver.begin()
                    s.gait = s.y = (speed * i) / 60
                    motion.sample(rig, s, i / 60)
                    solver.adjust(rig, s, i / 60, surface, 0, motion, 1, true)
                    const position = (joint: number, p: Vector3) => {
                        const { width, data } = atlas.image
                        const at = (k: number) => DataUtils.fromHalfFloat(data![width * 4 * motion.row + joint * 12 + k]!)
                        const f = (k: number) => (at(k) * p.x + at(k + 1) * p.y + at(k + 2) * p.z) * rig.scale + at(k + 3)
                        return new Vector3(f(0), f(4), f(8))
                    }
                    const hand = rig.arms[1]!.hand
                    const tip = position(B.right + 2, staffTip(hand))
                    expect(tip.y - surface(tip.x, tip.z)).toBeGreaterThan(0.01)
                    expect(position(B.right + 2, hand).distanceTo(position(B.right + 1, hand))).toBeLessThan(0.002)
                }
            }
        atlas.dispose()
    })
    it('refreshes a reused shadow row without changing the instance and skips terrain probes at range', () => {
        const army = createArmyRenderer(new Scene())
        const camera = new PerspectiveCamera(42, 1, 1, 3000)
        const light = new DirectionalLight()
        light.castShadow = true
        const view = { camera, light, guardDetail: true, viewportHeight: 720 }
        const s = Object.assign(soldier(1), { owner: 'player' as const, type: 'pikeman' as const })
        const empty = new Set<number>()
        const draw = (distance: number, grade: number) => {
            camera.position.set(0, 3.5, distance)
            camera.lookAt(0, 3.5, 0)
            let probes = 0
            army.update(
                [s],
                [],
                [],
                (x) => {
                    probes++
                    return x * grade
                },
                1,
                1,
                empty,
                empty,
                empty,
                view,
            )
            return probes
        }
        try {
            expect(draw(30, 0.1)).toBeGreaterThan(1)
            expect(army.stats.dirtyPoseBytes).toBe(32 + 32 * 12 * 2)
            draw(30, 0.1)
            expect(army.stats.shadowChanged).toBe(false)
            expect(army.stats.dirtyPoseBytes).toBe(0)
            draw(30, -0.1)
            expect(army.stats.shadowChanged).toBe(true)
            expect(army.stats.dirtyPoseBytes).toBe(32 * 12 * 2)
            expect(draw(640, -0.1)).toBe(1)
            expect(army.stats.unitLods[4]).toBe(1)
            expect(army.stats.dirtyPoseBytes).toBe(32)
        } finally {
            army.destroy()
        }
    })
    it('finds a step under just one boot even when the centre and all four grade samples are level', () => {
        const atlas = troopPoses(),
            solver = new ContactPoses(atlas),
            motion = new TroopMotion()
        const s = Object.assign(soldier(1), { moving: false, vy: 0 })
        const rig = rigs.player.pikeman
        const sample = (height: number) => {
            const surface = (x: number, z: number) => (x < -0.5 && z > 0.25 ? height * METER : 0)
            solver.begin()
            motion.sample(rig, s, 0)
            solver.adjust(rig, s, 0, surface, 0, motion, 1, true)
            return [0, 1].map((i) =>
                DataUtils.fromHalfFloat(atlas.image.data![motion.row * bones * 12 + (B.hip + i * 3 + 2) * 12 + 7]!),
            )
        }
        expect(sample(0)).toEqual([0, 0])
        expect(sample(0.16)[0]).toBeCloseTo(0.16, 3)
        expect(sample(0.16)[1]).toBe(0)
        expect(sample(0.09)[0]).toBeCloseTo(0.09, 3)
        expect(sample(0)).toEqual([0, 0])
        atlas.dispose()
    })
    it('invalidates a resting pose when only the ground under a foot changes or a walker reuses the slot', () => {
        const atlas = troopPoses(),
            solver = new ContactPoses(atlas),
            motion = new TroopMotion()
        const s = Object.assign(soldier(1), { moving: false, vy: 0 })
        const rig = rigs.player.pikeman
        let bump = 0
        // Neither the centre nor any of the four grade samples touches the bump.
        const ground = (x: number, z: number) => x * 0.12 + (x > 0 && z !== 0 ? bump : 0)
        const sample = (weight = 1) => {
            solver.begin()
            motion.sample(rig, s, 0)
            solver.adjust(rig, s, 0, ground, 0, motion, weight, true)
            const offset = atlas.image.width * 4 * motion.row
            return atlas.image.data!.slice(offset, offset + atlas.image.width * 4)
        }
        try {
            const rest = sample()
            expect(sample()).toEqual(rest)
            expect(solver.bytes).toBe(0)
            bump = 0.14
            const raised = sample()
            expect(raised).not.toEqual(rest)
            expect(solver.shadowChanged).toBe(true)
            expect(sample(0.5)).not.toEqual(raised)
            expect(sample()).toEqual(raised)
            s.moving = true
            s.vy = 6
            expect(sample()).not.toEqual(raised)
            s.moving = false
            s.vy = 0
            expect(sample()).toEqual(raised)
            expect(solver.shadowChanged).toBe(true)
        } finally {
            atlas.dispose()
        }
    })
    it('keeps private rows bounded, invalidates changed shadows, and uploads only dirty rows after the first draw', () => {
        const source = troopPoses(),
            second = troopPoses()
        const height = source.image.height
        const solver = new ContactPoses(source)
        expect(source.image.height).toBe(height + contactLimit)
        expect(second.image.height).toBe(height)
        expect(second.image.data).not.toBe(source.image.data)
        const motion = new TroopMotion(),
            rig = rigs.cpu.cavalry
        const s = soldier(1)
        const sample = (grade: number, cast = true, weight = 1) => {
            motion.sample(rig, s, 0)
            solver.adjust(rig, s, 0, (x) => grade * x, 0, motion, weight, cast)
            return motion.row
        }
        solver.begin()
        expect(sample(0.1)).toBe(height)
        expect(solver.shadowChanged).toBe(true)
        expect(source.updateRanges).toHaveLength(0)
        source.onUpdate!(source)
        solver.begin()
        expect(sample(0.1)).toBe(height)
        expect(solver.bytes).toBe(0)
        expect(solver.shadowChanged).toBe(false)
        solver.begin()
        expect(sample(-0.1, false)).toBe(height)
        expect(solver.shadowChanged).toBe(false)
        const size = source.image.width * 4
        expect(source.updateRanges).toEqual([{ start: height * size, count: size }])
        for (let i = 1; i < contactLimit; i++) expect(sample(0.1)).toBe(height + i)
        expect(sample(0.1)).toBeLessThan(height)
        expect(solver.bytes).toBe(size * 2 * contactLimit)
        expect(source.image.data!.subarray(0, height * size).every((v, i) => v === second.image.data![i])).toBe(true)
        solver.begin()
        expect(sample(0.1, true, 0)).toBeLessThan(height)
        s.state = 'dead'
        s.deathTime = 0
        expect(sample(0.1)).toBeLessThan(height)
        expect(solver.bytes).toBe(0)
        source.dispose()
        second.dispose()
    })
})
