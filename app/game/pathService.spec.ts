import { describe, expect, it, vi } from 'vitest'
import { TILE, TILE_PX, TILE_VARIANT } from './constants'
import { createPathService } from './pathService'
import { findPath } from './pathfinding'
import { getConstructionTile } from './playableArea'
import { getSlopeRouteMultiplier } from './terrain'

// 平坦な32×32マス。行の両端は確定ビットの境界にもなる。
vi.mock('./playableArea', () => ({
    PLAYABLE_GRID_MIN: 0, PLAYABLE_GRID_MAX: 31,
    getCellHeight: () => 0, getConstructionTile: vi.fn(() => undefined),
    getPlayableTile: (grid: number[][], x: number, y: number) => grid[y]![x]!,
}))
vi.mock('./terrain', async importOriginal => {
    const actual = await importOriginal<typeof import('./terrain')>()
    return { ...actual, getSlopeRouteMultiplier: vi.fn(actual.getSlopeRouteMultiplier) }
})

const plain = () => Array.from({ length: 32 }, () => Array<number>(32).fill(TILE.GRASS))
const point = (x: number, y: number) => ({ x: x * TILE_PX, y: y * TILE_PX })

describe('戦略目標への経路探索', () => {
    it('布陣の先読みは途中で開戦しても同じ道を返し、架橋時には準備済みの道も破棄する', () => {
        const grid = plain()
        for (let i = 0; i < 32; i++) grid[i]![14] = i === 25 ? TILE.BRIDGE : TILE.WALL
        const start = point(3, 5), goal = point(27, 5)
        const fresh = () => {
            const paths = createPathService(grid)
            paths.addGoal('fort', goal)
            return paths
        }
        const path = (p: ReturnType<typeof fresh>) => p.request(start.x, start.y, goal, 'fort')
        const expected = path(fresh())
        for (const budget of [1, 47, 4096]) {
            const p = fresh()
            expect(p.prepare('fort', start, 'foot', budget)).toBe(budget === 4096)
            expect(path(p)).toEqual(expected)
            expect(p.pendingCount).toBe(0)
        }
        const p = fresh()
        p.prepare('fort', start, 'foot', 4096)
        grid[5]![14] = TILE.BRIDGE
        p.refresh([{ gx: 14, gy: 5 }])
        expect(path(p)).toEqual([start, goal])
    })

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

    it('通れない始点で全域を探索せず、同じ目標への後続と地形変更後の経路を保つ', () => {
        const grid = plain()
        grid[10]![10] = TILE.WALL
        const service = createPathService(grid)
        const goal = point(15, 10), from = point(10, 10)
        service.addGoal('fort', goal)
        const step = vi.mocked(getSlopeRouteMultiplier)
        step.mockClear()
        expect(service.request(from.x, from.y, goal, 'fort')).toEqual([from, goal])
        expect(step).not.toHaveBeenCalled()
        const near = point(14, 10)
        expect(service.request(near.x, near.y, goal, 'fort')).toEqual([near, goal])
        expect(step).toHaveBeenCalled()
        grid[10]![10] = TILE.BRIDGE
        grid[10]![12] = TILE.WALL
        service.refresh([{ gx: 10, gy: 10 }, { gx: 12, gy: 10 }])
        expect(service.request(from.x, from.y, goal, 'fort')!.length).toBeGreaterThan(2)
    })

    it('建設した柵は歩けなくても経路用のコストがあるので、始点から探索を続ける', () => {
        const grid = plain(), start = point(8, 10), goal = point(12, 10)
        grid[10]![8] = grid[10]![10] = TILE.WALL
        const construction = vi.mocked(getConstructionTile)
        construction.mockImplementation((_, x, y) => x === 8 && y === 10 ? TILE.WALL : undefined)
        try {
            const service = createPathService(grid)
            service.addGoal('fort', goal)
            expect(service.walkable(start.x, start.y)).toBe(false)
            expect(service.request(start.x, start.y, goal, 'fort')!.length).toBeGreaterThan(2)
        } finally {
            construction.mockReset()
        }
    })

    it('森・沼・斜め移動の端数を保ち、探索を再開しても同じ曲がり角を選ぶ', () => {
        const grid = plain()
        for (let y = 1; y <= 13; y++) grid[y]![10] = y === 11 ? TILE.WATER : y === 7 ? TILE.MARSH : TILE.WALL
        for (let x = 10; x < 16; x++) grid[7]![x] = TILE_VARIANT.WOOD_DENSE_MAX
        grid[6]![8] = grid[6]![9] = grid[6]![11] = grid[5]![9] = TILE_VARIANT.WOOD_DENSE_MAX
        const goal = point(18, 8), start = point(3, 9)
        for (const first of [point(13, 9), point(1, 15), point(30, 30)]) {
            const service = createPathService(grid)
            service.addGoal('fort', goal)
            service.request(first.x, first.y, goal, 'fort')
            expect(service.request(start.x, start.y, goal, 'fort')).toEqual([
                start, point(7, 9), point(9, 7), point(11, 7), point(12, 8), goal,
            ])
        }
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

describe('臨時の目的地へのA*探索', () => {
    it('同コストの迂回で従来の曲がり角と端数を保ち、別の地図を探索しても返却済みの経路は変えない', () => {
        const grid = plain()
        grid[10]![10] = TILE.WALL
        const start = { x: 8 * TILE_PX + 1, y: 10 * TILE_PX }
        const goal = { x: 12 * TILE_PX + 1, y: 10 * TILE_PX }
        const route = (map: number[][]) => findPath(map, start.x, start.y, goal.x, goal.y)
        const detour = route(grid)
        expect(route(plain())).toEqual([start, goal])
        expect(route(grid)).toEqual(detour)
        expect(detour).toEqual([start, point(9, 11), point(11, 11), goal])
    })

    it('斜めの角を抜けず、到達不能・同一マス・範囲外の探索後にも正しい経路を返す', () => {
        const grid = plain()
        const s = TILE_PX
        grid[10]![11] = TILE.WALL
        expect(findPath(grid, 0, 0, 11 * s, 10 * s)).toEqual([point(0, 0), point(11, 10)])
        expect(findPath(grid, 0, 0, 1, 2)).toEqual([{ x: 1, y: 2 }])
        expect(findPath(grid, -s, 0, 0, 0)).toEqual([point(-1, 0), point(0, 0)])
        expect(findPath(grid, 10 * s, 10 * s, 11 * s, 11 * s)).toEqual([point(10, 10), point(10, 11), point(11, 11)])
    })

    it('終点が壁なら探索せず、始点だけが壁なら隣の通れるマスから迂回する', () => {
        const grid = plain(), s = TILE_PX
        grid[10]![10] = grid[10]![12] = TILE.WALL
        const step = vi.mocked(getSlopeRouteMultiplier)
        step.mockClear()
        expect(findPath(grid, 1, 2, 10 * s, 10 * s)).toEqual([{ x: 1, y: 2 }, point(10, 10)])
        expect(findPath(grid, 10 * s, 10 * s, 10 * s + 1, 10 * s)).toEqual([{ x: 10 * s + 1, y: 10 * s }])
        expect(step).not.toHaveBeenCalled()
        expect(findPath(grid, 10 * s, 10 * s, 14 * s, 10 * s).length).toBeGreaterThan(2)
    })

    it('探索回数の制限を守り、騎乗・徒歩・架橋後の経路を使い分ける', () => {
        const grid = plain()
        for (let y = 0; y < 32; y++) grid[y]![10] = y === 12 ? TILE.BRIDGE : TILE.WATER
        const start = point(4, 10), goal = point(16, 10)
        const service = createPathService(grid)
        const request = (m: 'foot' | 'mounted') => service.request(start.x, start.y, goal, 'chase', m)
        expect(request('foot')).toBeUndefined()
        expect(request('mounted')).toBeUndefined()
        service.process(1)
        expect(request('foot')).toContainEqual(point(10, 12))
        expect(request('mounted')).toBeUndefined()
        expect(service.pendingCount).toBe(1)
        service.process(1)
        expect(request('mounted')).toEqual([start, goal])
        grid[10]![10] = TILE.BRIDGE
        service.refresh([{ gx: 10, gy: 10 }])
        expect(request('foot')).toBeUndefined()
        service.process(1)
        expect(request('foot')).toEqual([start, goal])
    })
})
