import * as THREE from 'three'
import { createGroundMaterial, createSurfaceDetail } from './terrainSurface'
import { createFloorDetail } from './forestFloor'
import { barkMap } from './treeSurface'
import { createResources } from './resources'
import { applySurfaceSnow } from './snowCover'

/** Deterministic, tileable surface maps. All maps are owned by the scene. */
export function createSurfaceMaterials() {
    const resources = createResources()
    let seed = 3791
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296 }
    const makeMap = (kind: 'stone' | 'wood' | 'metal' | 'cloth') => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 512
        const ctx = canvas.getContext('2d')!
        const data = ctx.createImageData(512, 512)
        for (let y = 0; y < 512; y++) for (let x = 0; x < 512; x++) {
            const offset = (y * 512 + x) * 4
            let value = 170 + random() * 40
            if (kind === 'wood') value = 132 + Math.sin(x * .32 + Math.sin(y * .028) * 2) * 22 + random() * 28 + Math.sin(x * 1.3 + Math.sin(y * .01)) * 9
            if (kind === 'stone') {
                // 段ごとにずれた切石。目地に沿った欠けと石の面の明暗を同じ画像に焼く。
                const row = Math.floor(y / 32), sx = x + row % 2 * 32 + Math.round(8 * Math.sin(row * 3))
                const u = (sx + 64) % 64, v = y % 32
                const edge = Math.min(u, 63 - u, v, 31 - v) + random() * 1.6
                const block = Math.sin((Math.floor(sx / 64) & 7) * 13 + row * 29) * 21
                const vein = 9 * Math.sin(x * .11 + Math.sin(y * .28)) + 7 * Math.sin(y * .31 + x * .27)
                value = edge < 1.6 ? 76 + random() * 32 : 164 + block + vein + random() * 47
                    + (edge < 3 ? v > 28 || u < 3 ? 29 : -36 : 0)
            }
            if (kind === 'metal') value = 193 + random() * 30 + Math.sin(y * 3) * 8
            if (kind === 'cloth') {
                const seam = x % 128
                const fold = Math.sin(x * Math.PI / 32 + .6 * Math.sin(y * Math.PI / 256))
                value = 181 + random() * 25 + fold * 13 + (seam < 3 ? -44 : seam < 6 ? 19 : 0)
            }
            data.data[offset] = value
            data.data[offset + 1] = value
            data.data[offset + 2] = value
            data.data[offset + 3] = 255
        }
        ctx.putImageData(data, 0, 0)
        const map = new THREE.CanvasTexture(canvas)
        map.wrapS = map.wrapT = THREE.RepeatWrapping
        map.colorSpace = THREE.SRGBColorSpace
        map.anisotropy = 8
        return resources.own(map)
    }
    const maps = { stone: makeMap('stone'), wood: makeMap('wood'), metal: makeMap('metal'), cloth: makeMap('cloth') }
    // 色以外の設定が同じ静的部材だけをまとめる。明滅する窓や炎は個別の材質を保つ。
    type Family = keyof typeof maps | 'plain'
    const families = new WeakMap<THREE.Material, Family>()
    const batches = new Map<Family, THREE.MeshStandardMaterial>()
    const buildingMaterial = (source: THREE.MeshStandardMaterial) => {
        const family = families.get(source)
        if (!family) return source
        let batch = batches.get(family)
        if (!batch) {
            batch = resources.own(source.clone())
            batch.color.set(0xffffff)
            batch.vertexColors = true
            applySurfaceSnow(batch)
            batches.set(family, batch)
        }
        return batch
    }
    const make = (color: number, kind: keyof typeof maps, options: THREE.MeshStandardMaterialParameters = {}) => {
        const m = new THREE.MeshStandardMaterial({ color, map: maps[kind], bumpMap: maps[kind], bumpScale: kind === 'stone' ? .35 : kind === 'wood' ? .16 : .06, roughness: .9, ...options })
        // 陣地・城・拠点・橋の部材には、雪が降り続くと上の面に雪が積もる（地面は snowCover.ts の applySnowCover で別に積もらせる）。
        applySurfaceSnow(m)
        families.set(m, kind)
        return resources.own(m)
    }
    // 素材の種類ごとに色を共有する。透明度や発光が個別に変わる材質は対象外。
    const palette = (build: (color: number) => THREE.MeshStandardMaterial) => {
        const cache = new Map<number, THREE.MeshStandardMaterial>()
        return (color: number) => {
            if (!cache.has(color)) cache.set(color, build(color))
            return cache.get(color)!
        }
    }
    const material = palette(color => {
        const m = resources.own(new THREE.MeshStandardMaterial({ color, roughness: .82 }))
        applySurfaceSnow(m)
        families.set(m, 'plain')
        return m
    })
    const stoneOf = palette(color => make(color, 'stone'))
    const stone = stoneOf(0xa3a197)
    const woodOf = palette(color => make(color, 'wood'))
    const wood = woodOf(0x83634b)
    const barkTexture = resources.own(barkMap())
    const bark = resources.own(new THREE.MeshStandardMaterial({
        color: 0xb4a990, roughness: .94, map: barkTexture, bumpMap: barkTexture, bumpScale: .11,
    }))
    // 同じ幹でも周囲の木と明るさ・樹皮の向きをずらす。
    bark.onBeforeCompile = shader => {
        shader.vertexShader = 'varying float vBarkShade;\n' + shader.vertexShader.replace('#include <uv_vertex>', `
            #include <uv_vertex>
            vBarkShade = 1.;
            #ifdef USE_INSTANCING
                float variation = fract(dot(instanceMatrix[3].xz, vec2(.317, .193)));
                vBarkShade = .34 + .76 * variation;
                vMapUv.x += variation;
                vBumpMapUv.x += variation;
            #endif`)
        shader.fragmentShader = 'varying float vBarkShade;\n' + shader.fragmentShader.replace('#include <map_fragment>',
            '#include <map_fragment>\n diffuseColor.rgb *= vBarkShade;')
    }
    applySurfaceSnow(bark)
    const detail = resources.own(createSurfaceDetail())
    const floor = resources.own(createFloorDetail())
    const ground = resources.own(createGroundMaterial(detail, floor))
    const metal = palette(color => make(color, 'metal', { metalness: .8, roughness: .38, bumpScale: .025 }))
    const cloth = palette(color => make(color, 'cloth', { roughness: 1, side: THREE.DoubleSide }))
    return { stone, stoneOf, wood, woodOf, bark, ground, detail, floor, material, metal, cloth, buildingMaterial, destroy: resources.dispose }
}
