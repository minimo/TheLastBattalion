import * as THREE from 'three'
import { createMulberry32 } from '../../game/random'
import { TILE_PX } from '../../game/constants'
import { FORT_DEPTH } from '../../game/fortLayout'
import type { Fort } from '../../types/game'
import { smooth } from './landscape'
import { MESH_STEP } from './heightfield'

type HeightAt = (x: number, z: number) => number
export type TrailOffset = (x: number, z: number) => number
export const TREE_CLEARANCE = TILE_PX * 1.75

/** 正門を結ぶ東西方向の経路。各列で低く緩やかな道とその進入方向を記録し、東門から逆にたどる。 */
export function forestTrail(forts: Pick<Fort, 'x' | 'y' | 'kind'>[], heightAt: HeightAt) {
    const [west, east] = forts.filter(f => f.kind === 'camp').sort((a, b) => a.x - b.x)
    if (!west || !east) return
    const start = west.x + FORT_DEPTH * TILE_PX / 2, end = east.x - FORT_DEPTH * TILE_PX / 2
    if (end <= start) return
    const steps = Math.max(1, Math.round((end - start) / TILE_PX)), dx = (end - start) / steps
    // 元の門間を結ぶ線の両側160mまで、地形の頂点と同じ2m間隔で調べる。
    const range = 80, rows = 2 * range + 1, maxMove = 4
    const baseline = (i: number) => west.y + (east.y - west.y) * smooth(0, steps, i)
    const turns = new Int8Array((steps + 1) * rows)
    let cost = new Float64Array(rows).fill(Infinity)
    cost[range] = 0
    for (let i = 1; i <= steps; i++) {
        const x = start + i * dx, base = baseline(i)
        const next = new Float64Array(rows).fill(Infinity)
        // 門前は直進し、1マス前進する間の横移動を2マスまでに抑える。
        const span = Math.min(range, maxMove * Math.max(0, Math.min(i, steps - i) - 2))
        for (let row = range - span; row <= range + span; row++) {
            const offset = (row - range) * MESH_STEP, z = base + offset
            const h = heightAt(x, z)
            // 路肩を含めて高台や崖を避ける。門が高い場所にある場合も、経路を途切れさせない。
            const rise = Math.max(Math.abs(h - heightAt(x - dx, z)), Math.abs(h - heightAt(x + dx, z)),
                Math.abs(h - heightAt(x, z - TILE_PX)), Math.abs(h - heightAt(x, z + TILE_PX)))
            const terrain = .085 * rise ** 2 + .12 * Math.max(0, h - 36) ** 2
            let best = Infinity, turn = 0
            for (let move = -maxMove; move <= maxMove; move++) {
                const prev = row - move
                if (prev < 0 || prev >= rows || cost[prev] === Infinity) continue
                const change = move - turns[(i - 1) * rows + prev]!
                const candidate = cost[prev]! + .1 * move ** 2 + .16 * change ** 2
                if (candidate < best) { best = candidate; turn = move }
            }
            next[row] = best + terrain + (offset / 360) ** 2
            turns[i * rows + row] = turn
        }
        cost = next
    }
    const route = new Float64Array(steps + 1)
    let row = range
    for (let i = steps; i >= 0; i--) {
        route[i] = baseline(i) + (row - range) * MESH_STEP
        row -= turns[i * rows + row]!
    }
    // 折れ曲がりを丸め、中心線を地形の頂点間で補間する。門の内側は正門と同じ位置。
    const centers = route.map((z, i) => i < 2 || i > steps - 2 ? z
        : (route[i - 2]! + 4 * route[i - 1]! + 6 * z + 4 * route[i + 1]! + route[i + 2]!) / 16)
    return (x: number) => {
        if (x < west.x || x > east.x) return -Infinity
        if (x <= start) return west.y
        if (x >= end) return east.y
        const t = (x - start) / dx, i = Math.floor(t)
        return centers[i]! + (centers[i + 1]! - centers[i]!) * (t - i)
    }
}

/** 曲がり角の内側でも幅を保つため、描画と植生には最寄りの線分までの符号付き距離を使う。 */
export function trailOffset(center: (x: number) => number): TrailOffset {
    const reach = TILE_PX * 2
    return (x, z) => {
        const vertical = z - center(x)
        if (Math.abs(vertical) > reach * 4) return vertical
        let nearest = vertical * vertical
        let px = Math.floor(x / MESH_STEP) * MESH_STEP - reach, pz = center(px)
        for (; px < x + reach; px += MESH_STEP) {
            const next = center(px + MESH_STEP)
            if (Number.isFinite(pz) && Number.isFinite(next)) {
                const dz = next - pz
                const t = Math.max(0, Math.min(1, ((x - px) * MESH_STEP + (z - pz) * dz) / (MESH_STEP ** 2 + dz ** 2)))
                nearest = Math.min(nearest, (x - px - t * MESH_STEP) ** 2 + (z - pz - t * dz) ** 2)
            }
            pz = next
        }
        return Math.sign(vertical) * Math.sqrt(nearest)
    }
}

/** 約4m四方の砂粒、礫、落ち葉、小枝。Rは明暗、Gは枯葉の色、BAは高さの差分。 */
export function createFloorDetail() {
    const n = 512, random = createMulberry32(49672)
    const relief = new Float32Array(n * n)
    const data = new Uint8ClampedArray(n * n * 4)
    const at = (x: number, y: number) => (x & (n - 1)) + (y & (n - 1)) * n
    for (let i = 0; i < relief.length; i++) {
        const grain = random() + random() - 1
        relief[i] = grain * .18
        data[i * 4] = 118 + grain * 95
    }
    // 傾けた楕円を長軸に沿って描く。境界をまたぐ粒も反対側へ回り込ませる。
    const scatter = (count: number, kind: 'stone' | 'leaf' | 'stick') => {
        for (let i = 0; i < count; i++) {
            const x = random() * n, y = random() * n, angle = random() * Math.PI
            const c = Math.cos(angle), s = Math.sin(angle)
            const length = kind === 'stick' ? 8 + random() * 24 : kind === 'leaf' ? 3 + random() * 6 : .8 + random() ** 4 * 5
            const width = kind === 'stick' ? .5 + random() : length * (.28 + random() * .45)
            const light = 65 + random() * 140, warm = kind === 'stone' ? 0 : 65 + random() * 190
            const rx = Math.ceil(Math.abs(c) * length + Math.abs(s) * width + 1)
            const ry = Math.ceil(Math.abs(s) * length + Math.abs(c) * width + 1)
            for (let py = Math.floor(y) - ry; py <= y + ry; py++) for (let px = Math.floor(x) - rx; px <= x + rx; px++) {
                const u = ((px - x) * c + (py - y) * s) / length
                const v = ((py - y) * c - (px - x) * s) / width + .27 * Math.sin(u * 4 + angle)
                const r = u * u + v * v + (kind === 'leaf' ? .46 * Math.abs(u) : 0)
                if (r > 1.48) continue
                const k = at(px, py)
                if (r > 1 + random() * .15) {
                    data[k * 4]! *= .66
                    continue
                }
                const h = kind === 'leaf' ? .32 + .24 * Math.abs(v) : Math.sqrt(Math.max(0, 1 - r))
                relief[k] = h * .72 + random() * .09
                data[k * 4] = light * (.66 + h * .47) + random() * 32
                data[k * 4 + 1] = warm
            }
        }
    }
    scatter(13700, 'stone')
    scatter(450, 'leaf')
    scatter(110, 'stick')
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const i = at(x, y) * 4
        data[i + 2] = 128 + 152 * (relief[at(x - 1, y)]! - relief[at(x + 1, y)]!)
        data[i + 3] = 128 + 152 * (relief[at(x, y - 1)]! - relief[at(x, y + 1)]!)
    }
    const texture = new THREE.DataTexture(new Uint8Array(data.buffer), n, n)
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.generateMipmaps = true
    texture.magFilter = THREE.LinearFilter
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.anisotropy = 4
    texture.needsUpdate = true
    return texture
}
