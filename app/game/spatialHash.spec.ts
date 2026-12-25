import { describe, expect, it } from 'vitest'
import { PLAYABLE_MIN } from './playableArea'
import { createSpatialHash } from './spatialHash'
import type { Army, Soldier } from '../types/game'

function soldier(id: number, x: number, y: number, owner: Army): Soldier {
    return { id, x: PLAYABLE_MIN + x, y: PLAYABLE_MIN + y, owner, state: 'advance' } as Soldier
}

describe('近傍検索', () => {
    it('両軍の混在するセルでも、絞り込み前の走査順を保ち、再構築後に古い兵を残さない', () => {
        const hash = createSpatialHash()
        const soldiers = Array.from({ length: 1200 }, (_, i) => soldier(i, i % 80, i % 41, i % 3 ? 'player' : 'cpu'))
        soldiers[2]!.state = 'dead'
        const x = PLAYABLE_MIN + 16, y = PLAYABLE_MIN + 26
        const out: Soldier[] = []
        for (const group of [soldiers, soldiers.slice(0, 6), []]) {
            hash.rebuild(group)
            const all: Soldier[] = []
            hash.forEachNear(x, y, 26, s => { all.push(s) })
            expect(all.every(s => s.state !== 'dead')).toBe(true)
            for (const army of ['player', 'cpu', undefined] as const) {
                const count = hash.collectNear(x, y, 26, out, army)
                expect(out.slice(0, count)).toEqual(all.filter(s => !army || s.owner === army))
            }
        }
    })

    it('押し合いは最新の座標で自分と距離境界を除き、セルをまたいでも順番を変えない', () => {
        const hash = createSpatialHash()
        const self = soldier(0, 16, 16, 'player')
        const left = soldier(1, 14, 16, 'player'), right = soldier(2, 18, 16, 'cpu')
        const approaching = soldier(3, 28, 16, 'cpu'), leaving = soldier(4, 17, 16, 'cpu')
        const edge = soldier(5, 19, 20, 'player')
        hash.rebuild([self, left, right, approaching, leaving, edge])
        approaching.x = self.x
        leaving.x += 10
        const out: Soldier[] = []
        const count = hash.collectContacts(self, 6, 5, out)
        expect(out.slice(0, count).map(s => s.id)).toEqual([1, 3, 2])
    })

    it('押し合い中の位置更新は元のセル順と倍精度を保ち、増援・再構築後に古い位置を使わない', () => {
        const hash = createSpatialHash()
        const self = soldier(0, 16, 16, 'player'), left = soldier(1, 13, 16, 'cpu')
        const right = soldier(2, 21, 16, 'player'), leaving = soldier(3, 18, 16, 'cpu')
        const out: Soldier[] = []
        const d2: number[] = []
        const contacts = () => out.slice(0, hash.collectContacts(self, 6, 5, out, undefined, d2)).map((s, i) => {
            expect(d2[i]).toBe((s.x - self.x) ** 2 + (s.y - self.y) ** 2)
            return s.id
        })
        const group = [self, left, right, leaving]
        hash.rebuild(group, true)
        expect(contacts()).toEqual([1, 3])
        left.x = self.x + 1
        right.x -= 1e-8
        leaving.y += 10
        for (let i = 1; i < group.length; i++) hash.updatePosition(i, group[i]!)
        expect(contacts()).toEqual([1, 2])
        const reinforcements = Array.from({ length: 1100 }, (_, i) => soldier(i + 4, 100, 100, 'cpu'))
        hash.rebuild([...reinforcements, right, self], true)
        expect(contacts()).toEqual([2])
        hash.rebuild([self, right])
        right.x += 1
        expect(contacts()).toEqual([])
    })
})
