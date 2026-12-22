import { describe, expect, it } from 'vitest'
import { generateMap } from '../../game/mapGenerator'
import { createMulberry32, hashString } from '../../game/random'
import { createFortGroundSampler, fortGroundAt } from '../../game/fortLayout'
import { GRID_SIZE, TILE, TILE_PX } from '../../game/constants'
import { BRIDGE_HEIGHT, createHeightfield, MESH_STEP } from './heightfield'
import { TERRAIN_PROFILE } from '../../game/mapType'

describe('標準の地形の山', () => {
    const maps = ['1', '155433', '305894', '139595'].map(seed => generateMap(createMulberry32(hashString(seed)), 'standard').mapGrid)

    it('隣り合う頂点の勾配が上限を超えない', () => {
        for (const grid of maps) {
            const { heights, size } = createHeightfield(grid, [], 'standard')
            let steepest = 0
            for (let j = 0; j < size; j++) for (let i = 0; i < size - 1; i++) {
                steepest = Math.max(steepest, Math.abs(heights[j * size + i]! - heights[j * size + i + 1]!), Math.abs(heights[i * size + j]! - heights[(i + 1) * size + j]!))
            }
            expect(steepest / MESH_STEP).toBeLessThanOrEqual(TERRAIN_PROFILE.standard.maxGrade + 1e-3)
        }
    }, 60000)
})

describe('兵士の足元の高さ', () => {
    it('向きの異なる城とキャンプで、外周の斜面と重なった敷地を従来の順で合成する', () => {
        const forts = [
            { kind: 'camp', front: 1, originGx: 42, originGy: 20, groundHeight: 13.5 },
            { kind: 'castle', front: -1, originGx: 76, originGy: 22, groundHeight: 7 },
        ] as const
        for (const order of [forts, [...forts].reverse()]) {
            const sample = createFortGroundSampler(order)
            for (let x = -200; x < 2600; x += 37.5) for (let y = -100; y < 1900; y += 32.25) {
                let h = 2.3
                for (const fort of order) h = fortGroundAt(fort, x, y, fort.groundHeight, h) ?? h
                expect(sample(x, y, 2.3)).toBe(h)
            }
        }
    })

    it('岸の同じマスに接する複数の橋の坂を、縦横両方向と橋の端で判定する', () => {
        const grid = Array.from({ length: GRID_SIZE }, () => Array<number>(GRID_SIZE).fill(TILE.GRASS))
        // 岸の両側に橋を架け、地面より坂の高い場所を作る。
        for (const center of [100, 120]) {
            for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) {
                grid[center + j]![center + i] = TILE.WATER
            }
            grid[center]![center] = TILE.GRASS
            for (const sign of [-1, 1]) {
                if (center === 100) {
                    grid[center]![center + sign] = TILE.BRIDGE
                    grid[center]![center + 2 * sign] = TILE.GRASS
                } else grid[center + sign]![center] = TILE.BRIDGE
            }
        }
        const field = createHeightfield(grid, [], 'standard')
        for (const center of [100, 120]) {
            const c = center * TILE_PX, bank = field.heightAt(c, c)
            for (const sign of [-1, 1]) {
                const surface = (along: number, across: number) => center === 100
                    ? field.surfaceAt(c + sign * along, c + across)
                    : field.surfaceAt(c + across, c + sign * along)
                expect(surface(8, 0)).toBe(BRIDGE_HEIGHT)
                expect(surface(4, 7)).toBe(BRIDGE_HEIGHT + (bank - BRIDGE_HEIGHT) / 2)
                expect(surface(4, 7.01)).toBe(0)
                expect(surface(16, 0)).toBe(BRIDGE_HEIGHT)
            }
        }
    })
})
