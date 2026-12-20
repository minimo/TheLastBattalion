import { describe, expect, it, vi } from 'vitest'
import { TILE, TILE_PX } from './constants'
import { createPathService } from './pathService'
import { getSlopeRouteMultiplier } from './terrain'

// 平坦な32×32マス。行の両端は確定ビットの境界にもなる。
vi.mock('./playableArea', () => ({
    PLAYABLE_GRID_MIN: 0, PLAYABLE_GRID_MAX: 31,
    getCellHeight: () => 0, getConstructionTile: () => undefined,
    getPlayableTile: (grid: number[][], x: number, y: number) => grid[y]![x]!,
}))
vi.mock('./terrain', async importOriginal => {
    const actual = await importOriginal<typeof import('./terrain')>()
    return { ...actual, getSlopeRouteMultiplier: vi.fn(actual.getSlopeRouteMultiplier) }
})

const plain = () => Array.from({ length: 32 }, () => Array<number>(32).fill(TILE.GRASS))
const point = (x: number, y: number) => ({ x: x * TILE_PX, y: y * TILE_PX })

describe('戦略目標への経路探索', () => {
    it('近くの兵で全域を探索せず、同じマスの別目標から探索を再開し、終点の端数を保つ', () => {
        const service = createPathService(plain())
        const a = point(0, 0), b = { x: 1, y: 2 }
        service.addGoal('a', a)
        service.addGoal('b', b)
        const step = vi.mocked(getSlopeRouteMultiplier)
        step.mockClear()
        expect(service.request(0, 0, a, 'a')).toEqual([a, a])
        expect(step.mock.calls.length).toBeLessThan(8)
        const far = point(31, 31)
        expect(service.request(far.x, far.y, b, 'b')).toEqual([far, b])
        step.mockClear()
        const middle = point(0, 16)
        expect(service.request(middle.x, middle.y, a, 'a')).toEqual([middle, a])
        expect(step.mock.calls.length).toBeLessThanOrEqual(16 * 8)
    })

    it('目標への到達順序に影響されず、徒歩と騎乗で水のコストを区別し、地形変更後は再探索する', () => {
        const grid = plain()
        for (let y = 0; y < 32; y++) grid[y]![10] = y === 12 ? TILE.BRIDGE : TILE.WATER
        const goal = point(16, 10)
        const service = createPathService(grid)
        service.addGoal('east', goal)
        const start = point(4, 10)
        const request = (mobility: 'foot' | 'mounted') => service.request(start.x, start.y, goal, 'east', mobility)
        const foot = request('foot')
        expect(foot).toContainEqual(point(10, 12))
        expect(request('mounted')).toEqual([start, goal])
        grid[10]![10] = TILE.BRIDGE
        service.refresh([{ gx: 10, gy: 10 }])
        expect(request('foot')).toEqual([start, goal])
        grid[10]![10] = TILE.WATER
        service.refresh([{ gx: 10, gy: 10 }])
        service.request(0, 0, goal, 'east')
        expect(request('foot')).toEqual(foot)
    })

    it('角をすり抜けず、到達不能なマスの後も到達できるマスの経路を返す', () => {
        const grid = plain()
        grid[0]![1] = grid[1]![0] = TILE.WALL
        const service = createPathService(grid)
        const goal = point(3, 1)
        service.addGoal('test', goal)
        expect(service.request(0, 0, goal, 'test')).toEqual([point(0, 0), goal])
        expect(service.request(0, TILE_PX, goal, 'test')).toEqual([point(0, 1), goal])
        expect(service.request(TILE_PX, TILE_PX, goal, 'test')).toEqual([point(1, 1), goal])
    })
})
