import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { LOD } from '../performance/lod'
import { MAP_THEME } from './mapTheme'
import { createForest } from './forest'

// GPUを使わずに実際の形状、インスタンス、描画範囲を調べる。Canvasの描画だけを省略する。
const bark = new THREE.MeshStandardMaterial()
const kit = { surfaces: { bark } }
const styles = ['broadleaf', 'woodland', 'snowy'] as const
type Style = typeof styles[number]
const start = (style: Style, trees: { x: number; z: number; h: number; scale: number }[]) =>
    createForest(trees, kit, { style, outsideCount: 0 })

beforeEach(() => {
    const ctx = {
        beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, save() {}, restore() {},
        translate() {}, rotate() {}, ellipse() {}, arc() {}, createRadialGradient: () => ({ addColorStop() {} }),
    }
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
})
afterEach(() => vi.unstubAllGlobals())

const frustum = (camera: THREE.Camera) => new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
)

describe('樹冠と描画範囲', () => {
    it('森林では幹の傾きと葉色が木の並び順や描画距離に左右されない', () => {
        const row = Array.from({ length: 18 }, (_, i) => ({ x: i * 16, z: 0, h: 5, scale: 1 }))
        const appearance = (trees: typeof row, height: number) => {
            const forest = createForest(trees, kit, MAP_THEME.forest.trees)
            forest.update(new THREE.Vector3(0, height, 0))
            const samples = new Map<number, number[]>()
            const matrix = new THREE.Matrix4(), color = new THREE.Color()
            forest.group.traverseVisible(mesh => {
                if (!(mesh instanceof THREE.InstancedMesh) || !mesh.instanceColor) return
                for (let i = 0; i < mesh.count; i++) {
                    mesh.getMatrixAt(i, matrix)
                    mesh.getColorAt(i, color)
                    samples.set(matrix.elements[12]!, [...matrix.elements, ...color.toArray()])
                }
            })
            forest.destroy()
            return samples
        }
        const near = appearance(row, 40)
        expect(near.size).toBe(row.length)
        expect([...near.values()].some(m => Math.hypot(m[4]!, m[6]!) > .05)).toBe(true)
        expect(appearance([...row].reverse(), 1800)).toEqual(near)
    })

    it.each(['standard', 'forest'] as const)('%s の混交林は伐採するマスを樹種・詳細度で取り違えない', map => {
        const row = Array.from({ length: 18 }, (_, i) => ({ x: i * 16, z: 0, h: 5, scale: 1 }))
        const forest = createForest(row, kit, MAP_THEME[map].trees)
        const matrix = new THREE.Matrix4()
        const standing = (y: number) => {
            forest.update(new THREE.Vector3(0, y, 0))
            const cells: number[] = [], types = new Set<THREE.Material>()
            forest.group.traverseVisible(mesh => {
                if (!(mesh instanceof THREE.InstancedMesh) || !mesh.instanceColor) return
                types.add(mesh.material)
                for (let i = 0; i < mesh.count; i++) {
                    mesh.getMatrixAt(i, matrix)
                    if (matrix.determinant()) cells.push(matrix.elements[12]! / 16)
                }
            })
            expect(types.size).toBe(2)
            return cells.sort((a, b) => a - b)
        }
        const all = row.map((_, i) => i)
        expect(standing(30)).toEqual(all)
        forest.fell(all.filter(i => i % 2 === 0).map(gx => ({ gx, gy: 0 })))
        for (const height of [40, 530, 870, 1600]) expect(standing(height)).toEqual(all.filter(i => i % 2))
        forest.regrow()
        expect(standing(30)).toEqual(all)
        forest.destroy()
    })

    it.each([...styles, 'pine'] as const)('%s のLOD境界では樹冠と影の枝先が一致し、往復しても形が跳ねない', style => {
        const forest = createForest([{ x: 0, z: 0, h: 0, scale: 1 }], kit, {
            style: style === 'pine' ? 'woodland' : style, pineRatio: style === 'pine' ? 1 : 0, outsideCount: 0,
        })
        const camera = new THREE.Vector3(), sample = new THREE.Mesh()
        sample.morphTargetInfluences = [0]
        const leavesAt = (height: number) => {
            forest.update(camera.set(0, height, 0))
            let crown: THREE.InstancedMesh | undefined
            forest.group.traverseVisible(m => {
                if (m instanceof THREE.InstancedMesh && m.instanceColor && m.count) crown = m
            })
            return crown!
        }
        const weight = (mesh: THREE.InstancedMesh) => {
            mesh.getMorphAt(0, sample)
            return sample.morphTargetInfluences![0]!
        }
        const tips = (mesh: THREE.InstancedMesh, morphed: boolean, shadow: boolean) => {
            const g = mesh.geometry, points = new Set<string>()
            const p = morphed ? g.morphAttributes.position![0]! : g.getAttribute('position')
            if (shadow) Reflect.apply(mesh.onBeforeShadow, mesh, [])
            const end = Math.min(g.index!.count, g.drawRange.count)
            for (let i = 0; i < end; i++) {
                const j = g.index!.getX(i)
                points.add([p.getX(j), p.getY(j), p.getZ(j)].join(','))
            }
            if (shadow) Reflect.apply(mesh.onAfterShadow, mesh, [])
            return points
        }
        const limits = style === 'broadleaf' ? LOD.broadleaf : LOD.woodland
        for (const boundary of limits.distances) {
            const fine = leavesAt(boundary - limits.margin)
            expect(weight(fine)).toBeGreaterThan(0)
            expect(weight(fine)).toBeLessThan(1)
            expect(leavesAt(boundary + limits.margin).id).toBe(fine.id)
            expect(weight(fine)).toBe(1)
            const coarse = leavesAt(boundary + limits.margin + 60)
            expect(coarse.id).not.toBe(fine.id)
            for (const shadow of [false, true]) {
                const before = tips(fine, true, shadow)
                expect([...tips(coarse, false, shadow)].every(p => before.has(p))).toBe(true)
            }
            // 区画上端からの距離で切り替わるため、戻り側は最初に精細な木に戻る高さを探す。
            let y = boundary + limits.margin
            expect(leavesAt(y).id).toBe(coarse.id)
            while (y > boundary - limits.margin && leavesAt(y).id === coarse.id) y -= .25
            expect(leavesAt(y).id).toBe(fine.id)
            expect(weight(fine)).toBeCloseTo(1, 3)
        }
        forest.destroy()
    })

    it.each(styles)('%s の全段階で梢に明暗があり、回転した大木の枝先が描画範囲をはみ出さない', style => {
        const forest = start(style, [1, 1.82, 1.7].map((scale, i) => ({ x: 16 + i, z: 16, h: i * 5, scale })))
        const levels = new Set<THREE.BufferGeometry>()
        const matrix = new THREE.Matrix4(), vertex = new THREE.Vector3()
        for (const y of [40, 330, 620, 990, 1800]) {
            forest.update(new THREE.Vector3(16, y, 16))
            forest.group.traverseVisible(mesh => {
                if (!(mesh instanceof THREE.InstancedMesh)) return
                const g = mesh.geometry, p = g.getAttribute('position')
                for (let j = 0; j < mesh.count; j++) {
                    mesh.getMatrixAt(j, matrix)
                    let outside = false
                    for (let i = 0; i < p.count; i++) {
                        vertex.fromBufferAttribute(p, i).applyMatrix4(matrix)
                        if (!mesh.boundingSphere!.containsPoint(vertex)) outside = true
                    }
                    expect(outside).toBe(false)
                }
                if (!mesh.instanceColor) return
                levels.add(g)
                const color = g.getAttribute('color')
                expect(color.normalized).toBe(true)
                expect(g.getAttribute('normal').normalized).toBe(true)
                expect(g.getAttribute('uv').normalized).toBe(true)
                let bottom = 0, top = 0
                for (let i = 0; i < p.count; i++) {
                    if (p.getY(i) < p.getY(bottom)) bottom = i
                    if (p.getY(i) > p.getY(top)) top = i
                }
                expect(color.getX(top)).toBeGreaterThan(color.getX(bottom))
                expect(mesh.material.vertexColors).toBe(true)
            })
        }
        expect(levels.size).toBe(4)
        forest.destroy()
    })

    it.each(['woodland', 'snowy'] as const)('%s の遠景で枝を省いた後も各葉の根元が幹につながる', style => {
        const forest = start(style, [{ x: 0, z: 0, h: 0, scale: 1 }])
        for (const y of [1000, 1800]) {
            forest.update(new THREE.Vector3(0, y, 0))
            const leaves = forest.group.children[0]!.children[1] as THREE.InstancedMesh
            const p = leaves.geometry.getAttribute('position')
            for (let i = 0; i < p.count; i += 4) {
                const root = new THREE.Vector3().fromBufferAttribute(p, i + 2)
                    .lerp(new THREE.Vector3().fromBufferAttribute(p, i + 3), .5)
                expect(Math.hypot(root.x, root.z)).toBeLessThan(.001)
                expect(root.y).toBeLessThanOrEqual(22)
            }
        }
        forest.destroy()
    })
})

// 64×64本を同じ位置に置き、遠景から接写までの通常描画と影の合計を比較する。
const trees = Array.from({ length: 4096 }, (_, i) => {
    const x = i % 64, z = Math.floor(i / 64)
    return { x: x * 16 + 8 + 5 * Math.sin(x * 17 + z * 31), z: z * 16 + 8 + 5 * Math.cos(x * 13 + z * 7),
        h: 0, scale: 1.1 + .25 * Math.sin(x * 3 + z) }
})
describe('密集した森の描画量', () => {
    it.each(styles)('%s の各視点で影の描画後に範囲を戻し、描画回数と三角形数を抑える', style => {
        const forest = start(style, trees)
        const target = new THREE.Vector3(512, 14, 512), sun = new THREE.Vector3(-216, 750, -216)
        const camera = new THREE.PerspectiveCamera(42, 16 / 9, .1, 5000)
        const light = new THREE.OrthographicCamera(-1200, 1200, 1200, -1200, 1, 2600)
        light.position.copy(target).add(sun)
        light.lookAt(target)
        light.updateMatrixWorld()
        const shadow = frustum(light)
        const limits = style === 'broadleaf'
            ? [[48, 160000], [44, 368000], [48, 889000], [30, 938000]]
            : [[48, 111000], [47, 176000], [40, 746000], [24, 562000]]
        for (const [i, [y, z]] of ([[1700, 920], [840, 580], [260, 215], [60, 70]] as const).entries()) {
            camera.position.copy(target).add(new THREE.Vector3(0, y, z))
            camera.lookAt(target)
            camera.updateMatrixWorld()
            forest.update(camera.position)
            forest.cull!(camera, sun)
            forest.group.updateMatrixWorld()
            const view = frustum(camera)
            let draws = 0, triangles = 0, visibleTrees = 0
            forest.group.traverseVisible(mesh => {
                if (!(mesh instanceof THREE.InstancedMesh)) return
                const geometry = mesh.geometry
                if (mesh.castShadow && shadow.intersectsObject(mesh)) {
                    Reflect.apply(mesh.onBeforeShadow, mesh, [])
                    draws++
                    triangles += mesh.count * Math.min(geometry.index!.count, geometry.drawRange.count) / 3
                    Reflect.apply(mesh.onAfterShadow, mesh, [])
                    expect(geometry.drawRange).toEqual({ start: 0, count: Infinity })
                }
                if (!view.intersectsObject(mesh)) return
                if (mesh.instanceColor) visibleTrees += mesh.count
                draws++
                triangles += mesh.count * geometry.index!.count / 3
            })
            expect(visibleTrees).toBeGreaterThan(0)
            if (i === 0) expect(visibleTrees).toBe(trees.length)
            expect(draws).toBeLessThanOrEqual(limits[i]![0]!)
            expect(triangles).toBeLessThanOrEqual(limits[i]![1]!)
        }
        forest.destroy()
    })
})

describe('静止した全景の樹木', () => {
    const row = Array.from({ length: 100 }, (_, i) => ({
        x: i % 10 * 320 + 64, z: Math.floor(i / 10) * 320 + 64, h: 0, scale: 1,
    }))
    function overhead(size: number) {
        const camera = new THREE.OrthographicCamera(-size, size, size, -size, 1, 5000)
        camera.position.set(1504, 2000, 1504)
        camera.up.set(0, 0, -1)
        camera.lookAt(1504, 0, 1504)
        camera.updateMatrixWorld()
        return camera
    }
    const sun = new THREE.Vector3(-216, 750, -216)
    const light = frustum(overhead(480))
    const visible = (group: THREE.Group) => {
        const result: THREE.InstancedMesh[] = []
        group.traverseVisible(mesh => { if (mesh instanceof THREE.InstancedMesh) result.push(mesh) })
        return result
    }
    function instances(meshes: THREE.InstancedMesh[], shadow = false) {
        const entries: string[] = []
        for (const mesh of meshes) {
            if (shadow && (!mesh.castShadow || (mesh.frustumCulled && !light.intersectsObject(mesh)))) continue
            const count = mesh.count
            if (shadow) Reflect.apply(mesh.onBeforeShadow, mesh, [])
            const size = Math.min(mesh.geometry.index!.count, mesh.geometry.drawRange.count)
            for (let i = 0; i < mesh.count; i++) {
                const matrix = new THREE.Matrix4(), color = new THREE.Color()
                mesh.getMatrixAt(i, matrix)
                if (mesh.instanceColor) mesh.getColorAt(i, color)
                if (matrix.determinant()) entries.push([mesh.geometry.id, size, ...matrix.elements, ...color.toArray()].join(','))
            }
            if (shadow) Reflect.apply(mesh.onAfterShadow, mesh, [])
            expect(mesh.count).toBe(count)
            expect(mesh.geometry.drawRange.count).toBe(Infinity)
        }
        return entries.sort()
    }
    it.each([...styles, 'pine'] as const)('%s の配置・色・影を保ち、伐採、再生、移動、破棄に追従する', style => {
        const forest = createForest(row, kit, {
            style: style === 'pine' ? 'woodland' : style, outsideCount: 0, pineRatio: style === 'pine' ? 1 : 0,
        })
        const camera = overhead(1800)
        forest.update(camera.position)
        forest.cull!(camera, sun)
        const original = visible(forest.group)
        const before = instances(original), shadows = instances(original, true)
        expect(before.length).toBe(row.length * 2)
        expect(shadows.length).toBeGreaterThan(0)
        expect(shadows.length).toBeLessThan(row.length)
        forest.cull!(camera, sun, light)
        const packed = visible(forest.group)
        expect(packed.length).toBeLessThan(original.length)
        expect(packed.filter(mesh => !mesh.frustumCulled)).toHaveLength(2)
        expect(instances(packed, true)).toEqual(shadows)
        expect(instances(packed)).toEqual(before)

        expect(forest.fell([{ gx: -123, gy: -456 }])).toBe(false)
        expect(visible(forest.group)).toEqual(packed)
        expect(forest.fell([{ gx: 4, gy: 4 }])).toBe(true)
        expect(forest.fell([{ gx: 4, gy: 4 }])).toBe(false)
        expect(instances(visible(forest.group))).toHaveLength(before.length - 2)
        forest.cull!(camera, sun, light)
        expect(instances(visible(forest.group))).toHaveLength(before.length - 2)
        forest.regrow()
        expect(instances(visible(forest.group))).toEqual(before)
        forest.cull!(camera, sun, light)
        forest.cull!(camera, sun)
        expect(visible(forest.group)).toHaveLength(original.length)
        forest.update(new THREE.Vector3(64, 40, 64))
        expect(visible(forest.group).every(mesh => mesh.frustumCulled)).toBe(true)
        const release = packed.filter(mesh => !mesh.frustumCulled).map(mesh => vi.spyOn(mesh, 'dispose'))
        forest.destroy()
        for (const spy of release) expect(spy).toHaveBeenCalledTimes(1)
    })

    it('画面端の区画では画面内の木を残し、影にも映らない木を外す', () => {
        // Both trees occupy the same 320-unit chunk, only the first intersects the picture.
        const forest = start('broadleaf', [...row, { x: 3180, z: 64, h: 0, scale: 1 }])
        const camera = overhead(1500)
        forest.update(camera.position)
        forest.cull!(camera, sun)
        forest.cull!(camera, sun, light)
        const packed = visible(forest.group)
        expect(packed).toHaveLength(2)
        expect(instances(packed)).toHaveLength(row.length * 2)
        forest.destroy()
    })
})
