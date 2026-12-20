import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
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
