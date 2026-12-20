import { describe, expect, it } from 'vitest'
import * as T from 'three'
import { B, bones, troops, rigs, type TroopRig } from './troopRig'
import { buildTroop } from './troopMesh'
import { TroopMotion, troopPoses } from './troopMotion'
import type { Soldier } from '../../types/game'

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
                let color = false,
                    top = 0,
                    reach = 0
                for (const i of ids) {
                    const j = joints.getX(i)
                    used.add(j)
                    if (j === B.head) top = Math.max(top, p.getY(i))
                    if (j === B.right + 2) reach = Math.max(reach, p.getZ(i))
                    if (p.getY(i) === 0) soles.set(j, new T.Vector3().fromBufferAttribute(p, i))
                    const ratio = colors.getY(i) / tint.g
                    if (
                        ratio > 0.4 &&
                        ratio <= 1.01 &&
                        Math.abs(colors.getX(i) - tint.r * ratio) < 0.001 &&
                        Math.abs(colors.getZ(i) - tint.b * ratio) < 0.001
                    )
                        color = true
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
                for (const speed of [6, 18]) {
                    const s = soldier(r, { moving: true, vy: speed })
                    let lifted = false
                    for (let i = 0; i < 44; i++) {
                        s.gait = i * 0.4
                        movement.sample(r, s, 2)
                        const ys = list.map(([j, v]) => transform(movement.row, j, v).y)
                        expect(Math.min(...ys)).toBeGreaterThan(-0.002)
                        if (!r.rider || speed === 6) expect(Math.min(...ys)).toBeLessThan(0.002)
                        if (Math.max(...ys) > 0.06) lifted = true
                    }
                    expect(lifted).toBe(true)
                }
            }
            g.dispose()
        })
    }
    it('extends and recovers the spear with both feet planted', () => {
        const r = rigs.player.pikeman,
            hand = r.arms[1]!.hand.clone().multiplyScalar(r.scale)
        const z = (swing: number) => {
            movement.sample(r, soldier(r, { swing }), 1)
            expect(transform(movement.row, B.hip + 2, new T.Vector3()).y).toBeCloseTo(0)
            return transform(movement.row, B.right + 2, hand).z
        }
        const rest = z(0.45),
            strike = z(0.3)
        expect(strike).toBeGreaterThan(rest + 0.15)
        expect(z(0.1)).toBeLessThan(strike)
        expect(z(0)).toBeCloseTo(rest, 2)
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
        movement.sample(r, s, 2)
        const fall = movement.row
        movement.sample(r, s, 3)
        expect(movement.row).toBe(fall)
    })
})
