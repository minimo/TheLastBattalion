import { describe, expect, it, vi } from 'vitest'
import { PLAYABLE_MIN } from './playableArea'
import { createSpatialHash } from './spatialHash'
import { scanTargets } from './targeting'
import type { Soldier, Squad, UnitType } from '../types/game'

const center = PLAYABLE_MIN + 160

function soldier(id: number, offset: number, type: UnitType = 'infantry') {
    return {
        id, owner: id === 0 ? 'player' : 'cpu', type, squadId: id, targetId: -1,
        x: center, y: center + offset, state: 'advance', spottedUntil: 2, hp: 100, maxHp: 100,
    } as Soldier
}

function setup(self: Soldier, ...others: Soldier[]) {
    const hash = createSpatialHash()
    hash.rebuild([self, ...others])
    const squad = { order: 'charge', leaderId: 99, count: 3, size: 10 } as Squad
    const battle = { hash, time: 1 }
    const collect = vi.spyOn(hash, 'collectNear')
    const scan = (shift = 0) => scanTargets(battle, self, squad, undefined, undefined, 0, shift)
    return { battle, squad, collect, scan }
}

describe('兵の索敵', () => {
    it('近場で確定すれば敵だけを一度調べ、同点はセル内の元の順で決める', () => {
        const self = soldier(0, 0), first = soldier(1, 6), last = soldier(2, 6)
        const { collect, scan } = setup(self, first, last, soldier(3, 60))
        expect(scan().best).toBe(last)
        expect(collect).toHaveBeenCalledTimes(1)
        expect(collect.mock.calls[0]![2]).toBeLessThan(60)
        expect(collect.mock.calls[0]![4]).toBe('cpu')
    })

    it('兵種・現在の標的・攻撃命令の補正が重なる遠方の弓兵を見落とさない', () => {
        const self = soldier(0, 0, 'cavalry'), archer = soldier(1, -36, 'archer')
        const { squad, scan } = setup(self, soldier(2, 9), archer)
        self.targetId = archer.id
        squad.order = 'attack'
        squad.targetSquadId = archer.squadId
        expect(scan().best).toBe(archer)
    })

    it('再探索で同点になったときは視界全体で先に見つかる敵を選ぶ', () => {
        const far = soldier(1, -36)
        const { squad, scan } = setup(soldier(0, 0), soldier(2, 18), far)
        squad.order = 'attack'
        squad.targetSquadId = far.squadId
        expect(scan().best).toBe(far)
    })

    it('再探索が視界より狭くても、その範囲で確定した攻撃対象を残す', () => {
        const self = soldier(0, 0, 'cavalry'), target = soldier(1, 16)
        const { scan, collect } = setup(self, target, soldier(2, 61))
        expect(scan().best).toBe(target)
        expect(collect.mock.calls).toHaveLength(2)
        expect(collect.mock.calls[1]![2]).toBeLessThan(61)
    })

    it('同じティックに他のセルから接近した敵を現在位置で判定する', () => {
        const moving = soldier(2, 42)
        const { scan } = setup(soldier(0, 0), soldier(1, 6), moving)
        moving.y = center + 5
        expect(scan(37).best).toBe(moving)
    })

    it('持ち場と隊長からの距離制限を両方満たす境界上の敵を選ぶ', () => {
        const self = soldier(0, 0, 'pikeman'), edge = soldier(1, 40)
        const { battle, squad } = setup(self, edge, soldier(2, 7), soldier(3, 10))
        edge.y = center + 11
        const slot = { x: center, y: center + 19 }, leader = { x: center, y: center + 15 }
        expect(scanTargets(battle, self, squad, slot, leader, 4, 29).best).toBe(edge)
    })

    it('負傷兵は視界全体で士気を判定し、脱走した味方と未発見の敵を除く', () => {
        const self = soldier(0, 0), ally = soldier(1, 55), deserter = soldier(2, 12)
        self.owner = ally.owner = deserter.owner = 'cpu'
        self.hp = 20
        deserter.desertion = { x: center, y: center, time: 0, heading: 0 }
        const near = soldier(3, 3), far = soldier(4, -60), hidden = soldier(5, 1)
        near.owner = far.owner = hidden.owner = 'player'
        hidden.spottedUntil = 1
        const { scan, collect } = setup(self, ally, deserter, near, far, hidden)
        expect(scan()).toMatchObject({
            best: near, canFlee: true, canDesert: true, allies: 1, enemies: 2, ex: near.x + far.x, ey: near.y + far.y,
        })
        expect(collect).toHaveBeenCalledTimes(1)
    })

    it('偵察兵は無傷なら検索を省き、負傷時は人数を数えても標的を選ばない', () => {
        const self = soldier(0, 0, 'scout')
        const { scan, collect } = setup(self, soldier(1, 5))
        expect(scan().best).toBeUndefined()
        expect(collect).not.toHaveBeenCalled()
        self.hp = 15
        expect(scan()).toMatchObject({ best: undefined, enemies: 1 })
    })
    it('持ち場と隊長の両方に届くセルだけを調べ、負傷時は視界全体を数える', () => {
        const self = soldier(0, 0, 'pikeman')
        const near = soldier(1, 0), other = soldier(2, 50)
        const { battle, squad, collect } = setup(self, near, other)
        const post = { x: center, y: center + 48 }
        const scan = () => scanTargets(battle, self, squad, post, post, 3, 0)
        expect(scan().best).toBe(other)
        expect(collect.mock.results.map(r => r.value)).toEqual([0, 1])
        self.hp = 10
        expect(scan()).toMatchObject({ enemies: 2, best: other })
    })
    it('持ち場をまたいだ移動でも元のセルの優先順位を維持する', () => {
        const self = soldier(0, 0, 'pikeman'), a = soldier(1, -40), b = soldier(2, 40)
        const { battle, squad } = setup(self, a, b)
        a.y = b.y = center + 6
        expect(scanTargets(battle, self, squad, self, self, 6, 46).best).toBe(a)
    })
})
