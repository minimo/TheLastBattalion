import { createNoise2D } from 'simplex-noise'
import { createMulberry32, hashString } from '../../game/random'
import { TILE, TILE_PX, WORLD_SCALE as S } from '../../game/constants'
import { DIMENSIONS, m } from '../../game/dimensions'
import { TERRAIN_PROFILE } from '../../game/mapType'
import { MAP_MIN, MAP_MAX, reliefAt, type Heightfield } from './heightfield'
import { marshFor } from '../../game/marsh'

/** 遠景まで含めた地形の半分の幅（中心から四方へ）。部隊が動ける範囲の外に DIMENSIONS.landscapeMargin だけ続ける。 */
export const LANDSCAPE_RADIUS = m(DIMENSIONS.battlefield) / 2 + m(DIMENSIONS.playableMargin) + m(DIMENSIONS.landscapeMargin)
export const TERRAIN_CENTER = (MAP_MIN + MAP_MAX) / 2
export const smooth = (a: number, b: number, value: number) => {
    const t = Math.max(0, Math.min(1, (value - a) / (b - a)))
    return t * t * (3 - 2 * t)
}

/** 生成グリッドの外にある砦の平地。 */
export interface Foundation { minX: number; maxX: number; minY: number; maxY: number; height: number; margin: number }

/**
 * shape: 最後に地形の高さを置き換える（城の岩山）。戦場の内外で同じ関数を通すので、縁で段差ができない。
 */
export function createLandscape(grid: number[][], field: Heightfield, foundations: Foundation[] = [], shape?: (x: number, y: number, h: number) => number) {
    const noise = createNoise2D(createMulberry32(hashString(JSON.stringify(grid)) ^ 0x62a5b39))
    const { mapType } = field, { outerMountain: outer, maxGrade } = TERRAIN_PROFILE[mapType]
    // 荒野の山は頂の平らな台地になる。
    const terrace = (h: number) => {
        const k = h / 36, f = k - Math.floor(k)
        return (Math.floor(k) + smooth(.7, 1, f)) * 36
    }
    const mouths: { x: number; y: number; dx: number; dy: number; width: number }[] = []
    const n = grid.length
    for (let side = 0; side < 4; side++) {
        let start = -1
        for (let i = 0; i <= n; i++) {
            const tile = side === 0 ? grid[0]?.[i] : side === 1 ? grid[n - 1]?.[i] : side === 2 ? grid[i]?.[0] : grid[i]?.[n - 1]
            const river = i < n && (tile === TILE.WATER || tile === TILE.BRIDGE)
            if (river && start < 0) start = i
            if (!river && start >= 0) {
                const middle = (start + i - 1) * TILE_PX / 2
                mouths.push({ x: side < 2 ? middle : side === 2 ? MAP_MIN : MAP_MAX, y: side >= 2 ? middle : side === 0 ? MAP_MIN : MAP_MAX,
                    dx: side === 2 ? -1 : side === 3 ? 1 : 0, dy: side === 0 ? -1 : side === 1 ? 1 : 0, width: (i - start) * TILE_PX / 2 })
                start = -1
            }
        }
    }
    const marsh = marshFor(grid, mapType)
    const inside = (x: number, y: number) => x >= MAP_MIN && x <= MAP_MAX && y >= MAP_MIN && y <= MAP_MAX
    const distanceOutside = (x: number, y: number) => Math.hypot(Math.max(MAP_MIN - x, 0, x - MAP_MAX), Math.max(MAP_MIN - y, 0, y - MAP_MAX))
    const baseHeightAt = (x: number, y: number) => {
        if (inside(x, y)) return field.heightAt(x, y)
        const distance = distanceOutside(x, y)
        // Broad, gently warped ridges keep the distant silhouette rounded.
        // 遠くの山並みは戦場の倍率に合わせて大きく、高くする。
        const warpX = x + noise(x * .0009 / S, y * .0009 / S) * 100 * S
        const warpY = y + noise(x * .0009 / S + 60, y * .0009 / S) * 100 * S
        const ridgeNoise = noise(warpX * .001 / S, warpY * .001 / S)
        const ridge = 1 - ridgeNoise * ridgeNoise
        let mountain = ridge ** outer.sharp * (outer.base + outer.far * smooth(250 * S, 1800 * S, distance)) * Math.sqrt(S)
        if (mapType === 'wasteland') mountain = terrace(mountain)
        // 魔王城の周りの山は、鋸のように尖った岩山。
        if (mapType === 'demonland') mountain += Math.abs(noise(x * .007, y * .007)) * 40 * Math.sqrt(S) * ridge * smooth(100 * S, 900 * S, distance)
        let h = mapType === 'standard'
            ? 18 + mountain + noise(x * .0018, y * .0018) * 12 + noise(x * .004, y * .004) * 2
            : reliefAt(mapType, noise, x, y) - 5 + mountain + noise(x * .0018, y * .0018) * 6
        h = Math.max(8, h)
        // Rivers continue out of the battlefield, meandering through the wider valley.
        for (const mouth of mouths) {
            const along = (x - mouth.x) * mouth.dx + (y - mouth.y) * mouth.dy
            if (along < 0) continue
            const across = (x - mouth.x) * -mouth.dy + (y - mouth.y) * mouth.dx
            const meander = noise(along * .0015 / S, mouth.x * .013 + mouth.y * .017) * Math.min(110 * S, along * .2)
            const width = mouth.width + Math.min(28, along * .012)
            const bank = Math.abs(across - meander) - width
            const riverbed = Math.max(-6, bank * .6)
            // 高い山を切る谷ほど幅を広げ、谷の斜面を上限の勾配に収める（smooth の傾きは最大で平均の1.5倍）。
            const valley = Math.max(110, h * 1.5 / maxGrade)
            h = Math.min(h, riverbed + h * smooth(4, valley, bank))
        }
        if (marsh) {
            // 湿地は部隊の動ける範囲まで湿地の形のまま続き、その外で山並みに上がる。
            const reach = Math.max(Math.abs(x - TERRAIN_CENTER), Math.abs(y - TERRAIN_CENTER))
            h = marsh.heightAt(x, y) + Math.max(0, h - 8) * smooth(900 * S, 1250 * S, reach)
        } else {
            const boundary = field.heightAt(Math.max(MAP_MIN, Math.min(MAP_MAX, x)), Math.max(MAP_MIN, Math.min(MAP_MAX, y)))
            h = boundary + (h - boundary) * smooth(0, 200 * S, distance)
        }
        // 砦は平地に建ち、周りはなだらかに丘へつながる。戦場の縁で効果を弱め、内側の地形と段差なくつなぐ。
        for (const f of foundations) {
            const outside = Math.hypot(Math.max(f.minX - x, 0, x - f.maxX), Math.max(f.minY - y, 0, y - f.maxY))
            h += (f.height - h) * (1 - smooth(0, f.margin, outside)) * smooth(0, 16, distance)
        }
        return h
    }
    const heightAt = shape ? (x: number, y: number) => shape(x, y, baseHeightAt(x, y)) : baseHeightAt
    return { field, noise, inside, distanceOutside, heightAt,
        surfaceAt: (x: number, y: number) => inside(x, y)
            ? shape ? Math.max(0, shape(x, y, field.surfaceAt(x, y))) : field.surfaceAt(x, y)
            : Math.max(0, heightAt(x, y)),
    }
}
