import { bend } from './troopJoints'
import { describe, expect, it } from 'vitest'
import type { Soldier } from '../../types/game'
import { gaitPhase, impactPitch, impactTurn, movementHeading, runWeight, type GaitState } from './troopGait'
import { TroopMotion, troopPoses } from './troopMotion'
import { poseOwners } from './troopFall'
import { B, rigs, troops } from './troopRig'
import { GuardMotion } from './guard'
import { createGuardCore } from './guardModel'
import { ContactPoses } from './troopContact'
import { DataUtils, Matrix4, Quaternion, Vector3 } from 'three'

const soldier = () => ({
    id: 1, state: 'advance', hp: 100, heading: 0, moving: true,
    x: 0, y: 0, vx: 0, vy: 6, gait: 0.9, swing: 0, attackTimer: 1,
}) as Soldier
const flat = () => 0

describe('行軍と戦闘のつなぎ', () => {
    it.each([false, true])('長距離の行軍後も同じ足から加減速し、停止中は遷移を進めない mounted=%s', (mounted) => {
        const state: GaitState = { shift: 0 }
        const s = soldier()
        s.gait = 7684.7
        const walk = gaitPhase(state, s, 36, mounted, 0.01, 0.28)
        expect(runWeight(state, 5)).toBe(0)
        expect(gaitPhase(state, s, 400, mounted, 0.01, 0.28)).toBeCloseTo(walk)
        expect(runWeight(state, 5.09)).toBeCloseTo(0.5)
        expect(runWeight(state, 5.09)).toBeCloseTo(0.5)
        expect(runWeight(state, 5.19)).toBe(1)
        expect(gaitPhase(state, s, 36, mounted, 0.01, 0.28)).toBeCloseTo(walk)
        expect(runWeight(state, 5.28)).toBeCloseTo(0.5)
        expect(runWeight(state, 1)).toBe(0)
    })
    it('急旋回では短い向きに曲がり、味方を避けた後も攻撃方向を変えない', () => {
        const state: GaitState = { shift: 0 }
        const s = soldier()
        s.heading = Math.PI - 0.1
        movementHeading(state, s, 0, false)
        s.heading = -Math.PI + 0.1
        expect(movementHeading(state, s, 0.01, false)).toBeCloseTo(Math.PI - 0.01)
        s.yieldSide = 1
        expect(movementHeading(state, s, 0.12, false)).toBeGreaterThan(s.heading)
        s.swing = 0.45
        expect(movementHeading(state, s, 0.13, false)).toBe(s.heading)
        expect(s.heading).toBeCloseTo(-Math.PI + 0.1)
    })
    it('盾で受けると反動が小さくなり、背後からの被弾では前にのけぞる', () => {
        const s = soldier()
        s.impact = { time: 2, side: 0.6, front: 0.8, shield: false }
        const turn = impactTurn(s, 2.08)
        expect(turn).toBeLessThan(0)
        expect(impactPitch(s, 2.08)).toBeLessThan(0)
        s.impact.shield = true
        expect(Math.abs(impactTurn(s, 2.08))).toBeLessThan(Math.abs(turn))
        s.impact.shield = false
        s.impact.front = -0.8
        expect(impactPitch(s, 2.08)).toBeGreaterThan(0)
        expect(impactPitch(s, 2.5)).toBe(0)
        s.state = 'dead'
        expect(impactTurn(s, 2.08)).toBe(0)
    })
    it('どの兵種でも加速中や左右の被弾中に他の兵種の姿勢を参照しない', () => {
        const motion = new TroopMotion()
        for (const rig of troops) {
            const s = soldier()
            motion.sample(rig, s, 0)
            s.vy = 20
            motion.sample(rig, s, 0.09)
            expect(motion.blend).toBeCloseTo(0.5)
            expect(poseOwners[motion.row]).toBe(rig.id)
            expect(poseOwners[motion.incline]).toBe(rig.id)
            for (const side of [-1, 1]) {
                s.impact = { time: 1, side, shield: false }
                for (let i = 0; i < 36; i++) {
                    motion.sample(rig, s, 1 + i / 100)
                    expect(poseOwners[motion.row]).toBe(rig.id)
                    expect(poseOwners[motion.incline]).toBe(rig.id)
                }
            }
        }
    })
    it('移動しながらの抜剣では柄が右手を離れず、足は歩行を続ける', () => {
        const model = createGuardCore()
        const motion = new GuardMotion()
        const solver = new ContactPoses(model.poses)
        try {
            const s = soldier()
            s.weaponReady = 0.55
            motion.sample(model.clips, s, 1, flat)
            const walk = motion.row
            solver.adjust(rigs.player.infantry, s, 1, flat, 0, motion, 1, true)
            expect(motion.row).not.toBe(walk)
            const { data, width } = model.poses.image
            const at = (row: number, bone: number, point: Vector3) => {
                const start = (Math.floor(row) * width * 4) + bone * 12
                const values = Array.from(data!.subarray(start, start + 12), DataUtils.fromHalfFloat)
                return point.clone().applyMatrix4(new Matrix4().fromArray([...values, 0, 0, 0, 1]).transpose())
            }
            const hilt = new Vector3(0.3424, 1.16, 0.2438)
            expect(at(motion.row, 20, hilt).distanceTo(at(motion.row, 13, hilt))).toBeLessThan(0.003)
            const boot = new Vector3(0.1, 0.08, 0)
            const walking = at(walk, 16, boot).lerp(at(walk + 1, 16, boot), walk % 1)
            expect(at(motion.row, 16, boot).distanceTo(walking)).toBeLessThan(0.005)
        } finally {
            model.dispose()
        }
    })
})

describe('発進、停止と旋回', () => {
    it('停止時は残留速度で足踏みせず、最後の一歩から待機へ戻る', () => {
        const motion = new TroopMotion()
        const s = soldier()
        const rig = rigs.player.pikeman
        s.moving = false
        s.state = 'hold'
        motion.sample(rig, s, 0)
        expect(motion.travelling).toBe(false)
        s.moving = true
        s.state = 'advance'
        motion.sample(rig, s, 0.08)
        expect(motion.crossfade).toBe(true)
        expect(motion.blend).toBeCloseTo(0.5)
        motion.sample(rig, s, 0.17)
        s.moving = false
        s.state = 'hold'
        motion.sample(rig, s, 0.22)
        const foot = motion.row
        s.gait += 0.5
        motion.sample(rig, s, 0.27)
        expect(motion.row).toBe(foot)
        expect(motion.blend).toBeCloseTo(0.5)
        motion.sample(rig, s, 0.27)
        expect(motion.blend).toBeCloseTo(0.5)
        motion.sample(rig, s, 0.38)
        expect(motion.travelling).toBe(false)
    })
    it('剣士は旋回方向に体を傾け、停止中の抜剣を優先する', () => {
        const model = createGuardCore()
        try {
            const motion = new GuardMotion()
            const s = soldier()
            motion.sample(model.clips, s, 0, flat)
            s.heading = 1.5
            motion.sample(model.clips, s, 0.05, flat)
            expect(motion.bank).toBeGreaterThan(0)
            s.moving = false
            motion.sample(model.clips, s, 0.1, flat)
            expect(motion.heading).toBeCloseTo(0.9)
            expect(motion.crossfade).toBe(true)
            s.weaponReady = 0.5
            motion.sample(model.clips, s, 0.12, flat)
            expect(motion.bank).toBe(0)
            expect(motion.travelling).toBe(false)
            expect(motion.heading).toBe(s.heading)
            expect(motion.row).toBeCloseTo(model.clips.Draw.start + model.clips.Draw.frames / 2)
        } finally {
            model.dispose()
        }
    })
})

describe('接写の関節と矢つがえ', () => {
    it('手が肩に重なる場合と曲げ方向が腕と平行な場合も肘を保つ', () => {
        const a = new Vector3()
        const joint = new Vector3(0, 1, 0)
        const b = new Vector3(0, 2, 0)
        for (const end of [a, joint]) {
            const mid = bend(a, joint, b, a, end, end.clone())
            expect(mid.distanceTo(a)).toBeCloseTo(1)
            expect(mid.distanceTo(end)).toBeCloseTo(1)
        }
    })
    it.each([rigs.player.archer, rigs.cpu.archer])('$name の弦と手を仰角と時間の両方で補間する', (rig) => {
        const atlas = troopPoses()
        const motion = new TroopMotion()
        const solver = new ContactPoses(atlas)
        const s = soldier()
        s.moving = false
        s.state = 'fight'
        s.arrows = 5
        const nock = rig.arms[1]!.hand.clone().multiplyScalar(rig.scale)
        const { data, width } = atlas.image
        const matrix = (bone: number) => {
            const start = motion.row * width * 4 + bone * 12
            const values = Array.from(data!.subarray(start, start + 12), DataUtils.fromHalfFloat)
            return new Matrix4().fromArray([...values, 0, 0, 0, 1]).transpose()
        }
        try {
            for (s.aim of [0.3, 0.8, 1.3]) {
                let previous: Quaternion | undefined
                for (let k = 0; k < 110; k++) {
                    const step = (k + 0.5) / 10
                    s.swing = 0.7 * (1 - step / 11)
                    solver.begin()
                    motion.sample(rig, s, k / 150, true, 0, 1)
                    expect(motion.drawMix).toBeGreaterThan(0)
                    solver.adjust(rig, s, k / 150, flat, 0, motion, 1, true)
                    const shoulder = new Quaternion().setFromRotationMatrix(matrix(B.right)).normalize()
                    if (previous) expect(shoulder.angleTo(previous)).toBeLessThan(0.15)
                    previous = shoulder
                    if (step < 7) expect(matrix(B.arrow).determinant()).toBe(0)
                    else {
                        const tail = nock.clone().applyMatrix4(matrix(B.arrow))
                        for (const bone of [B.string, B.string + 1, B.right + 2])
                            expect(nock.clone().applyMatrix4(matrix(bone)).distanceTo(tail)).toBeLessThan(0.003)
                    }
                }
            }
        } finally {
            atlas.dispose()
        }
    })
})
