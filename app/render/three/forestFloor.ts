import * as THREE from 'three'
import { createMulberry32 } from '../../game/random'
import { TILE_PX } from '../../game/constants'
import { FORT_DEPTH } from '../../game/fortLayout'
import type { Fort } from '../../types/game'
import { smooth } from './landscape'

/** 森の両陣の門を結ぶ踏み跡。地面、草、幹が同じ中心線を使う。通行判定は元のマスのまま。 */
export function forestTrail(forts: Pick<Fort, 'x' | 'y' | 'kind'>[]) {
    const [west, east] = forts.filter(f => f.kind === 'camp').sort((a, b) => a.x - b.x)
    if (!west || !east) return
    const start = west.x + FORT_DEPTH * TILE_PX / 2, end = east.x - FORT_DEPTH * TILE_PX / 2
    if (end <= start) return
    return (x: number) => {
        if (x < west.x || x > east.x) return -Infinity
        const d = x - start
        const bend = 29 * Math.sin(d * .009) + 9 * Math.sin(d * .024) + 2 * Math.sin(d * .057)
        return west.y + (east.y - west.y) * smooth(start, end, x) + bend * smooth(40, 190, Math.min(d, end - x))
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
