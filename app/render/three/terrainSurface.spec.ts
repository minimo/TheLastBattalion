import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { terrainIndices } from './terrainMesh'
import { createGroundMaterial, createSurfaceDetail, createWaterMaterial } from './terrainSurface'
import { createUndergrowth } from './undergrowth'
import { createFloorDetail, forestTrail, trailOffset, TREE_CLEARANCE } from './forestFloor'
import { FORT_DEPTH } from '../../game/fortLayout'
import { TILE_PX } from '../../game/constants'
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

describe('森の踏み跡と下草', () => {
    it('東西どちらが自陣でも両端が正門に一致し、砦が一つなら道を作らない', () => {
        const west = { x: 200, y: 400, kind: 'camp' } as const
        const east = { x: 2800, y: 1200, kind: 'camp' } as const
        const path = forestTrail([east, west], () => 24)!
        const gate = FORT_DEPTH * TILE_PX / 2
        expect(path(west.x + gate)).toBe(west.y)
        expect(path(east.x - gate)).toBe(east.y)
        expect(forestTrail([west], () => 24)).toBeUndefined()
    })

    it('直線上の高台と急斜面を迂回し、滑らかに正門へ戻る', () => {
        const west = { x: 280, y: 800, kind: 'camp' } as const
        const east = { x: 2328, y: 800, kind: 'camp' } as const
        const height = (x: number, z: number) => 22 + Math.min(36, Math.max(0, 200 - Math.hypot(x - 1304, z - 800)))
        const path = forestTrail([west, east], height)!
        const gate = FORT_DEPTH * TILE_PX / 2
        expect(path(west.x + gate)).toBe(west.y)
        expect(path(east.x - gate)).toBe(east.y)
        expect(path(west.x - 1)).toBe(-Infinity)
        expect(path(east.x + 1)).toBe(-Infinity)
        for (let x = west.x + gate; x <= east.x - gate; x += 4) {
            expect(height(x, path(x))).toBe(22)
            expect(Math.abs(path(x) - path(x - 4))).toBeLessThanOrEqual(8)
        }
    })

    it('斜めの道や曲がり角でも、幹の間隔は最寄りの路面までの距離で決める', () => {
        const offset = trailOffset(x => Math.abs(x))
        // 真横に計ると28より大きいが、実際は路肩に近い。
        expect(offset(0, 32)).toBeCloseTo(32 / Math.SQRT2)
        expect(offset(0, 32)).toBeLessThan(TREE_CLEARANCE)
        expect(offset(0, -32)).toBe(-32)
        expect(offset(10, 10)).toBe(0)
    })

    it('道と敷地を避け、画質や視点を戻すと元の場所に生える', () => {
        const cover = createUndergrowth(() => 24, x => x < 0, () => .3, (_, z) => z)
        const camera = new THREE.Vector3(10, 40, 0)
        const grass = cover.group.children[0] as THREE.InstancedMesh
        cover.update(camera, 1, 1)
        const count = grass.count
        expect(count).toBeGreaterThan(100)
        const initial = grass.instanceMatrix.array.slice(0, 16 * count)
        for (let i = 0; i < count; i++) {
            if (initial[16 * i + 12]! < 0 || Math.abs(initial[16 * i + 14]!) < 8) throw new Error('敷地か道の上に草がある')
        }
        cover.update(camera, .65, .4)
        expect(grass.count).toBeLessThan(count)
        cover.update(new THREE.Vector3(600, 40, 0), 1, 1)
        cover.update(new THREE.Vector3(10, 1000, 0), 1, 1)
        expect(cover.group.visible).toBe(false)
        cover.update(camera, 1, 1)
        expect(grass.count).toBe(count)
        expect(initial.every((v, i) => v === grass.instanceMatrix.array[i])).toBe(true)
        cover.destroy()
    })
})

describe('地表と水面の素材', () => {
    it('地面・川・氷が同じ模様を参照し、視界と積雪の処理を保つ', () => {
        const detail = createSurfaceDetail()
        expect(detail.wrapS).toBe(THREE.RepeatWrapping)
        expect(detail.wrapT).toBe(THREE.RepeatWrapping)
        expect(detail.generateMipmaps).toBe(true)
        const floor = createFloorDetail()
        const soil = createGroundMaterial(detail, floor)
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
        expect(ground.uniforms.floorDetail?.value).toBe(floor)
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
        floor.dispose(); soil.dispose(); river.material.dispose(); ice.material.dispose(); detail.dispose(); shade.destroy()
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
