import { afterAll, describe, expect, it } from 'vitest'
import { DataUtils, Vector3 } from 'three'
import type { Soldier } from '../../types/game'
import { GuardMotion } from './guard'
import { createGuardCore } from './guardModel'
import { TroopMotion, troopPoses } from './troopMotion'
import { B, rigs, troops } from './troopRig'
import { contactLimit } from './troopContact'
import { fallDuration, poseOwners } from './troopFall'
import { poseRows } from './troopVariation'

const guard = createGuardCore()
const troopsAtlas = troopPoses()
afterAll(() => {
    guard.dispose()
    troopsAtlas.dispose()
})

for (const rig of [rigs.player.infantry, ...troops])
    describe(rig.name, () => {
        const heavy = rig.id < 0
        const atlas = heavy ? guard.poses : troopsAtlas
        const head = heavy ? 4 : B.head
        function sample(time: number, options: Partial<Soldier> = {}, detail = 1) {
            const s = { id: 1, hp: 100, state: 'hold', swing: 0, moving: false, ...options } as Soldier
            const motion = heavy ? new GuardMotion() : new TroopMotion()
            if (motion instanceof GuardMotion) motion.sample(guard.clips, s, time, () => 0, true, 0, detail)
            else motion.sample(rig, s, time, true, 0, detail)
            return motion
        }
        function matrix(row: number, bone: number) {
            const index = row * atlas.image.width * 4 + bone * 12
            return Array.from(atlas.image.data!.subarray(index, index + 12), DataUtils.fromHalfFloat)
        }
        function position(row: number, bone: number, p: Vector3) {
            const m = matrix(row, bone)
            const v = (n: number) => m[n]! * p.x + m[n + 1]! * p.y + m[n + 2]! * p.z + m[n + 3]!
            return new Vector3(v(0), v(4), v(8))
        }
        it('breathes, scans both ways, changes posture with fatigue and keeps its feet planted', () => {
            const rest = sample(0).row,
                left = sample(4.8).row,
                right = sample(11.2).row
            expect(matrix(left, head)[2]! * matrix(right, head)[2]!).toBeLessThan(-0.15)
            expect(matrix(rest, head)).not.toEqual(matrix(sample(0.8).row, head))
            expect(matrix(rest, head)).not.toEqual(matrix(sample(0, { tired: true }).row, head))
            expect(sample(4.97).row).toBe(sample(4.97, {}, 0).row)
            expect(sample(4.97).blend).toBeGreaterThan(0)
            expect(sample(12.8).row).toBe(rest)
            if (rig.rider) for (const bone of [B.tail, B.muzzle]) expect(matrix(left, bone)).not.toEqual(matrix(right, bone))
            const feet = heavy ? [16, 19] : rig.rider ? [22, 25, 28, 31] : [10, 13]
            for (const foot of feet)
                for (const key of [left, right, sample(1.5, { tired: true }).row]) {
                    const p = new Vector3(0, 0, 0)
                    expect(position(key, foot, p).distanceTo(position(rest, foot, p))).toBeLessThan(0.003)
                }
        })
        it('loads a bent leg before the torso lands and never rotates the whole pose as one piece', () => {
            const duration = heavy ? guard.clips.Fall.frames / 60 : fallDuration(rig.rider)
            const scale = heavy ? 0.01 : rig.scale
            const hip = heavy ? new Vector3(-10, 83, 0) : rig.rider ? rig.limbs[0]!.hip : rig.legs[0]!.hip
            const ankle = heavy ? new Vector3(-16, 11, 17) : rig.rider ? rig.limbs[0]!.foot : rig.legs[0]!.ankle
            const leg = heavy ? 14 : rig.rider ? B.limb : B.hip
            const neck = heavy ? new Vector3(-3.4, 146, 9.6) : rig.neck
            for (const [front, side] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
            ] as const) {
                const hit = { state: 'dead', deathTime: 0, impact: { time: 0, front, side, shield: false } } as const
                function point(t: number, bone: number, p: Vector3) {
                    const { row, incline, blend } = sample(t * duration, hit)
                    if (!heavy) {
                        expect(poseOwners[row]).toBe(rig.id)
                        if (blend) expect(poseOwners[incline]).toBe(rig.id)
                    }
                    const bind = p.clone().multiplyScalar(scale)
                    return position(row, bone, bind).lerp(position(incline, bone, bind), blend)
                }
                const length = (t: number) => point(t, leg, hip).distanceTo(point(t, leg + 2, ankle))
                expect(length(0.45)).toBeLessThan(length(0) - 0.1)
                expect(point(0.45, leg, hip).y).toBeLessThan(point(0, leg, hip).y - 0.16)
                expect(point(0.45, head, neck).y).toBeGreaterThan(point(1, head, neck).y + 0.28)
                if (!heavy || front !== 1) {
                    // A supporting foot stays on the ground during the hit.
                    expect(point(0.13, leg + 2, ankle).y).toBeCloseTo(point(0, leg + 2, ankle).y, 2)
                }
                if (rig.rider) {
                    const saddle = new Vector3(0, 154, 0)
                    const rider = point(0.45, head, neck).sub(point(0.45, B.mount, saddle))
                    const fixed = point(0.45, B.mount, neck).sub(point(0.45, B.mount, saddle))
                    expect(rider.distanceTo(fixed)).toBeGreaterThan(0.12)
                }
            }
        })
        it('keeps both elbows attached and lets them fall beside the ribs on a backward landing', () => {
            const duration = heavy ? guard.clips.Fall.frames / 60 : fallDuration(rig.rider)
            const scale = heavy ? 0.01 : rig.scale
            const arms = heavy
                ? [
                      {
                          shoulder: new Vector3(-24.6, 131, 10.5),
                          elbow: new Vector3(-32.1, 104, 12.5),
                          hand: new Vector3(-23.7, 113, 40.3),
                      },
                      {
                          shoulder: new Vector3(19.4, 131, -3.5),
                          elbow: new Vector3(29.9, 104, -1.5),
                          hand: new Vector3(34.24, 116, 24.38),
                      },
                  ]
                : rig.arms
            for (const [front, side] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
            ] as const) {
                const impact = { time: 0, front, side, shield: false }
                for (const t of [0.74, 0.79, 0.84, 0.92, 1]) {
                    const { row, incline, blend } = sample(t * duration, { state: 'dead', deathTime: 0, impact })
                    function joint(bone: number, p: Vector3) {
                        const bind = p.clone().multiplyScalar(scale)
                        return position(row, bone, bind).lerp(position(incline, bone, bind), blend)
                    }
                    for (const [i, arm] of arms.entries()) {
                        const bone = (heavy ? 8 : B.left) + 3 * i
                        const shoulder = joint(bone, arm.shoulder)
                        const elbow = joint(bone, arm.elbow)
                        const hand = joint(bone + 1, arm.hand)
                        expect(elbow.distanceTo(joint(bone + 1, arm.elbow))).toBeLessThan(0.004)
                        expect(hand.distanceTo(joint(bone + 2, arm.hand))).toBeLessThan(0.004)
                        const angle = shoulder.clone().sub(elbow).angleTo(hand.clone().sub(elbow))
                        expect(angle).toBeGreaterThan(Math.PI / 3)
                        expect(angle).toBeLessThan(Math.PI * 0.96)
                        if (front !== 1 || rig.rider) continue
                        // A plausible bend angle alone still allows the hammer elbow
                        // to point up and behind the head. +Z points towards the feet.
                        expect(elbow.y).toBeLessThan(shoulder.y)
                        expect(elbow.z).toBeGreaterThan(shoulder.z)
                        if (rig.type === 'engineer') {
                            expect(hand.z).toBeGreaterThan(elbow.z)
                            expect(shoulder.y - elbow.y).toBeGreaterThan(0.3 * shoulder.distanceTo(elbow))
                            if (t === 1) expect(elbow.y).toBeLessThan(0.2)
                        }
                    }
                }
            }
        })
        it('uses the fatal direction at all distances and holds the landing until removal', () => {
            expect(atlas.image.height + contactLimit).toBeLessThanOrEqual(poseRows)
            const dead = { state: 'dead', deathTime: 2 } as const
            const origin = sample(2, dead).row
            const held = new Set<number>()
            for (const [front, side] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1],
            ] as const) {
                const impact = { front, side, time: 2, shield: false }
                const hit = { ...dead, impact }
                expect(sample(2, hit).row).toBe(origin)
                const end = sample(4, hit)
                expect(end.blend).toBe(0)
                expect(sample(7, hit, 0).row).toBe(end.row)
                held.add(end.row)
                const p = position(
                    end.row,
                    head,
                    heavy ? new Vector3(-0.032, 1.5, 0.088) : rig.neck.clone().multiplyScalar(rig.scale),
                )
                if (side) expect(p.x * side).toBeLessThan(-0.85)
                else if (!rig.rider) expect(p.z * front).toBeLessThan(-0.85)
                expect(p.y).toBeLessThan(0.75)
                if (side || front < 0) expect(sample(2.14, hit).blend).toBeGreaterThan(0)
                expect(sample(5, { ...dead, impact: { ...impact, time: 1 } }).row).toBe(sample(5, dead).row)
            }
            expect(held.size).toBe(4)
        })
    })
