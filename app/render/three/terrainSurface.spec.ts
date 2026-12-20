import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { terrainIndices } from './terrainMesh'
import { createGroundMaterial, createSurfaceDetail, createWaterMaterial } from './terrainSurface'
import { MAP_THEME } from './mapTheme'
import { grassDensity } from '../performance/lod'
import { applySnowCover } from './snowCover'
import { createVisionShade, softenVision } from './visionShade'

describe('地形の詳細度', () => {
    it.each([
        { xs: [0, 1, 3, 5], ys: [1, 3, 5, 6] },
        { xs: [1, 3, 5, 7], ys: [1, 3, 5] },
        { xs: [1, 3], ys: [1, 3] },
    ])('粗い区画の四辺は細かい区画と同じ辺を使い、裏面や隙間を作らない $xs × $ys', ({ xs, ys }) => {
        const size = 9
        const boundary = (indices: number[]) => {
            const edges = new Set<number>()
            let area = 0
            for (let i = 0; i < indices.length; i += 3) {
                const a = indices[i]!, b = indices[i + 1]!, c = indices[i + 2]!
                const x = (v: number) => v % size, y = (v: number) => Math.floor(v / size)
                const twice = (y(b) - y(a)) * (x(c) - x(a)) - (x(b) - x(a)) * (y(c) - y(a))
                expect(twice).toBeGreaterThan(0)
                area += twice / 2
                for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
                    if (!edges.delete(v * size * size + u)) edges.add(u * size * size + v)
                }
            }
            expect(area).toBe((xs.at(-1)! - xs[0]!) * (ys.at(-1)! - ys[0]!))
            return edges
        }
        const full = (v: number[]) => Array.from({ length: v.at(-1)! - v[0]! + 1 }, (_, i) => v[0]! + i)
        const detailed = terrainIndices(full(xs), full(ys), size)
        const coarse = terrainIndices(xs, ys, size)
        expect(coarse.length).toBeLessThan(detailed.length)
        expect(boundary(coarse)).toEqual(boundary(detailed))
    })

    it('草は俯瞰時に間引き、近づくと設定した密度まで戻る', () => {
        expect(grassDensity(1600, 1, .8)).toBe(0)
        expect(grassDensity(1050, 1, .8)).toBe(.4)
        expect(grassDensity(1050, .65, .4)).toBe(0)
        expect(grassDensity(20, .65, .4)).toBe(.4)
    })
})

describe('地表と水面の素材', () => {
    it('地面・川・氷が同じ模様を参照し、視界と積雪の処理を保つ', () => {
        const detail = createSurfaceDetail()
        expect(detail.wrapS).toBe(THREE.RepeatWrapping)
        expect(detail.wrapT).toBe(THREE.RepeatWrapping)
        expect(detail.generateMipmaps).toBe(true)
        const soil = createGroundMaterial(detail)
        applySnowCover(soil)
        const river = createWaterMaterial(MAP_THEME.standard.water, detail)
        const ice = createWaterMaterial(MAP_THEME.snowfield.water, detail)
        const shade = createVisionShade()
        const compile = (material: THREE.Material, lib: typeof THREE.ShaderLib.standard) => {
            const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
            const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material)
            shade.apply(mesh)
            material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
            expect(shader.uniforms.surfaceDetail?.value).toBe(detail)
            expect(shader.fragmentShader).toContain('visionLit')
            mesh.geometry.dispose()
            return shader
        }
        const ground = compile(soil, THREE.ShaderLib.lambert)
        expect(ground.fragmentShader).toContain('snowAmount')
        expect(ground.fragmentShader).toContain('texture2D(surfaceDetail')
        const water = compile(river.material, THREE.ShaderLib.standard)
        river.update(5)
        expect(water.uniforms.riverTime?.value).toBe(5)
        expect(water.fragmentShader).toContain('riverTime *')
        const frozen = compile(ice.material, THREE.ShaderLib.standard)
        expect(frozen.fragmentShader).not.toContain('riverTime *')
        expect(ice.material.opacity).toBe(1)
        expect(ice.material.customProgramCacheKey()).not.toBe(river.material.customProgramCacheKey())
        soil.dispose(); river.material.dispose(); ice.material.dispose(); detail.dispose(); shade.destroy()
    })
})

describe('視界マスク', () => {
    it('端を含む3×3の重み付き平均と、横・縦に分けた処理が一致する', () => {
        const n = 13
        const mask = Uint8Array.from({ length: n * n }, (_, i) => Number((i * 31 % 37) < 19))
        const out = new Uint8Array(n * n)
        softenVision(mask, out, new Uint8Array(n * n), n)
        const clamp = (v: number) => Math.max(0, Math.min(n - 1, v))
        for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
            let sum = 0
            for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
                sum += mask[clamp(y + j) * n + clamp(x + i)]! * (i ? 1 : 2) * (j ? 1 : 2)
            }
            expect(out[y * n + x]).toBe(Math.floor(sum * 255 / 16))
        }
    })
})
