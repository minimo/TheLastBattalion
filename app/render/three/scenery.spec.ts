import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { gateArch, tentCanvas } from './buildingShapes'
import { createResources } from './resources'
import { createBridgeBatches } from './bridgeBatches'
import { createForest } from './forest'
import { createModelKit, type ModelKit } from './models'
import { createFortCamp } from './fortCamp'
import { createCastle } from './castle'
import { createConstructionRenderer } from './constructions'
import type { Construction, Fort } from '../../types/game'

// テクスチャの画素は検査しない。配置・投影・インスタンスは実際の Three.js を使う。
function makeKit() {
    const ctx = {
        createImageData: () => ({ data: new Uint8ClampedArray(512 * 512 * 4) }),
        putImageData() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        fill() {}, save() {}, restore() {}, translate() {}, rotate() {}, ellipse() {},
    }
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) })
    return createModelKit()
}
afterEach(() => vi.unstubAllGlobals())

describe('景観の描画', () => {
    it('回転した橋の床と傾斜の高さを区画結合・遠近の切替後も拾える', () => {
        const kit = makeKit()
        const batches = createBridgeBatches(kit)
        const tile = new THREE.Group()
        tile.position.set(32, 0, 16)
        tile.rotation.y = Math.PI / 2
        kit.part(tile, kit.rounded, kit.surfaces.wood, 0, 3, 0, 14, 2, 16)
        const ramp = kit.part(tile, kit.rounded, kit.surfaces.wood, 0, 5, 12, 14, 1, 9)
        ramp.rotation.x = -.4
        kit.part(tile, kit.cylinder, 0x454746, 5, 4, 5, .1, .1, .1)
        batches.add(tile)
        batches.finish()
        expect(batches.group.children).toHaveLength(2)
        const wood = batches.group.children[0] as THREE.InstancedMesh
        expect(wood.count).toBe(2)
        for (const distance of [100, 1200, 100]) {
            batches.update(new THREE.Vector3(32, distance, 16))
            expect(wood.geometry === kit.box).toBe(distance > 520)
            for (const x of [32, 44]) {
                const ray = new THREE.Raycaster(new THREE.Vector3(x, 100, 16), new THREE.Vector3(0, -1, 0))
                const expected = ray.intersectObject(tile)[0]!.point.y
                expect(ray.intersectObject(batches.group)[0]!.point.y).toBeCloseTo(expected, 4)
            }
        }
        const dispose = vi.fn()
        kit.box.addEventListener('dispose', dispose)
        batches.destroy()
        expect(dispose).not.toHaveBeenCalled()
        kit.destroy()
    })

    it('広葉樹は俯瞰で枝を残したまま房を減らし、接写に戻すと元の形を使う', () => {
        const kit = makeKit()
        const forest = createForest([{ x: 0, z: 0, h: 0, scale: 1 }], kit)
        const sample = (height: number) => {
            forest.update(new THREE.Vector3(0, height, 0))
            const meshes = forest.group.children[0]!.children as THREE.InstancedMesh[]
            const leaves = meshes.find(m => m.instanceColor)!
            const triangles = meshes.reduce((sum, m) => sum + m.geometry.index!.count * m.count / 3, 0)
            return { leaves, triangles, parts: meshes.length }
        }
        const near = sample(50), middle = sample(310), far = sample(760)
        expect(middle.parts).toBe(near.parts)
        expect(middle.triangles).toBeLessThan(near.triangles / 2)
        expect(middle.triangles).toBeGreaterThan(far.triangles)
        expect(middle.leaves.instanceMatrix).toBe(near.leaves.instanceMatrix)
        expect(middle.leaves.instanceColor).toBe(near.leaves.instanceColor)
        expect(sample(50).leaves).toBe(near.leaves)
        forest.destroy()
        kit.destroy()
    })

    it.each(['broadleaf', 'woodland', 'dead'] as const)('%s は影の描画範囲を戻し、伐採・再生を全段階に反映する', style => {
        const kit = makeKit()
        const forest = createForest([{ x: 16, z: 32, h: 3, scale: 1 }], kit, { style, outsideCount: 0 })
        const near = new THREE.Vector3(16, 40, 32), far = new THREE.Vector3(16, 3000, 32)
        const meshes = () => {
            const result: THREE.InstancedMesh[] = []
            forest.group.traverseVisible(o => { if (o instanceof THREE.InstancedMesh) result.push(o) })
            return result
        }
        forest.update(near)
        if (style !== 'dead') {
            const leaves = meshes().find(m => m.instanceColor)!
            Reflect.apply(leaves.onBeforeShadow, leaves, [])
            expect(leaves.geometry.drawRange.count).toBeLessThan(leaves.geometry.index!.count)
            Reflect.apply(leaves.onAfterShadow, leaves, [])
            expect(leaves.geometry.drawRange.count).toBe(Infinity)
        }
        const transforms = () => meshes().flatMap(m => Array.from(m.instanceMatrix.array))
        const original = transforms()
        if (style === 'dead') {
            const fixed = new THREE.Vector3(16, 600, 32)
            for (const [scale, expected] of [[1, 20], [.65, 8], [1, 20]] as const) {
                forest.update(fixed, scale)
                expect(meshes()[0]!.count).toBe(expected)
            }
        }
        forest.update(far)
        if (style === 'dead') expect(meshes()[0]!.count).toBe(8)
        forest.fell([{ gx: 1, gy: 2 }])
        for (const camera of [far, new THREE.Vector3(16, 800, 32), new THREE.Vector3(16, 310, 32), near]) {
            forest.update(camera)
            for (const mesh of meshes()) for (let i = 0; i < mesh.count; i++) {
                const matrix = new THREE.Matrix4()
                mesh.getMatrixAt(i, matrix)
                expect(matrix.determinant()).toBe(0)
            }
        }
        forest.regrow()
        expect(transforms()).toEqual(original)
        forest.destroy()
        kit.destroy()
    })

    it('建設物や下見を消すときは固有の形状だけを解放し、共有部材を残す', () => {
        const kit = makeKit()
        const renderer = createConstructionRenderer(kit, () => 0)
        const center = { x: 32, y: 32 }
        const site: Construction = {
            id: 1, kind: 'outpost', owner: 'player', axis: 'x', area: [{ gx: 2, gy: 2 }],
            center, walls: [], deck: [], ends: [], valid: true, reason: '',
            progress: 1, complete: true, work: 1, hp: 100, maxHp: 100, workPoints: [],
            approach: center, interior: [], workers: 0, seenBy: { player: true, cpu: false },
            occupation: 0, occupiers: 0,
        }
        const shared = vi.fn()
        const palette = [kit.material, kit.metal, kit.cloth, kit.surfaces.stoneOf]
        const materials = palette.map(make => make(0x123456))
        expect(new Set(materials).size).toBe(palette.length)
        palette.forEach((make, i) => expect(make(0x123456)).toBe(materials[i]))
        for (const resource of [kit.box, kit.lowCylinder, ...materials]) resource.addEventListener('dispose', shared)

        const watchGeometry = () => {
            const disposed = vi.fn()
            const unique = new Set<THREE.BufferGeometry>()
            renderer.group.traverse(o => {
                if (o instanceof THREE.Mesh && o.layers.isEnabled(0)) unique.add(o.geometry)
            })
            expect(unique.size).toBeGreaterThan(0)
            for (const g of unique) g.addEventListener('dispose', disposed)
            return () => expect(disposed).toHaveBeenCalledTimes(unique.size)
        }
        renderer.update([site])
        const checkSite = watchGeometry()
        renderer.update([])
        checkSite()
        renderer.preview(site)
        const checkPreview = watchGeometry()
        renderer.preview(null)
        checkPreview()
        renderer.destroy()
        expect(shared).not.toHaveBeenCalled()
        kit.destroy()
        expect(shared).toHaveBeenCalledTimes(materials.length + 2)
        checkSite()
        checkPreview()
    })

    it('城門は中央で高く、迫石の下と両端に通路を残す', () => {
        const geometry = gateArch(72, 18)
        const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })
        const gate = new THREE.Mesh(geometry, material)
        const hits = (y: number, z: number) => new THREE.Raycaster(
            new THREE.Vector3(30, y, z), new THREE.Vector3(-1, 0, 0),
        ).intersectObject(gate).length
        expect(hits(16, 30)).toBe(0)
        expect(hits(25, 0)).toBe(0)
        expect(hits(25, 27)).toBeGreaterThan(0)
        expect(hits(30, 0)).toBeGreaterThan(0)
        geometry.dispose(); material.dispose()
    })

    it('兵舎は入口の軸に沿って棟木と幕が重なる', () => {
        const tent = tentCanvas()
        const p = tent.getAttribute('position')
        const ends = new Set<number>()
        for (let i = 0; i < p.count; i++) if (p.getY(i) === 9) {
            ends.add(p.getX(i))
            expect(p.getZ(i)).toBeCloseTo(0)
        }
        expect(ends).toEqual(new Set([-12, 12]))
        tent.dispose()
    })

    it('共有頂点のある箱と押し出し形状を、回転・非均等拡縮したまま結合する', () => {
        const kit = makeKit(), owner = createResources()
        const group = new THREE.Group(), arch = gateArch(48, 16)
        const box = kit.part(group, kit.box, kit.surfaces.wood, 3, 2, 7, 2, 4, 5)
        const gate = kit.part(group, arch, kit.surfaces.wood, -5, 4, 3, 1, 2, .8)
        box.rotation.z = .4
        gate.rotation.y = -.7
        const expected = [box, gate].map(mesh => {
            mesh.updateMatrix()
            return new THREE.BufferGeometry().copy(mesh.geometry).applyMatrix4(mesh.matrix)
        })
        kit.bake(group, owner)
        const merged = (group.children[0] as THREE.Mesh).geometry
        for (const name of ['position', 'normal', 'uv']) {
            expect(Array.from(merged.getAttribute(name).array)).toEqual(expected.flatMap(g => Array.from(g.getAttribute(name).array)))
        }
        const offset = kit.box.getAttribute('position').count
        expect(Array.from(merged.index!.array)).toEqual([
            ...kit.box.index!.array,
            ...Array.from({ length: arch.getAttribute('position').count }, (_, i) => offset + i),
        ])
        expect(merged.hasAttribute('color')).toBe(false)
        expected.forEach(g => g.dispose())
        arch.dispose(); owner.dispose(); kit.destroy()
    })

    it('色の違う木材を一括描画し、遠景で金具だけを外し、戻すと結合した形を再利用する', () => {
        const kit = makeKit(), owner = createResources()
        const statics = new THREE.Group(), root = new THREE.Group()
        root.position.set(2000, 0, 0)
        root.rotation.y = Math.PI
        root.scale.setScalar(2)
        const red = kit.surfaces.woodOf(0xff0000), blue = kit.surfaces.woodOf(0x0000ff)
        kit.part(statics, kit.box, red, 0, 0, 0, 6, 8, 4)
        kit.part(statics, kit.box, kit.metal(0x606060), 0, 0, 0, .4, .4, 4)
        kit.part(statics, kit.box, blue, 8, 0, 0, 6, 8, 4)
        kit.part(statics, kit.lowCylinder, red, 8, 10, 0, .2, 14, .2)
        kit.part(statics, kit.box, blue, 4, 0, 0, .5, 7, .5)
        const update = kit.bakeBuilding(statics, owner, root)
        const meshes = statics.children.filter(o => o.layers.isEnabled(0)) as THREE.Mesh[]
        expect(meshes).toHaveLength(2)
        const [wood, metal] = meshes as [THREE.Mesh, THREE.Mesh]
        const geometry = wood.geometry
        const colors = geometry.getAttribute('color')
        expect(colors.getX(0)).toBeGreaterThan(0)
        expect(colors.getZ(24)).toBeGreaterThan(0)
        expect(red.color.getHex()).toBe(0xff0000)
        const camera = new THREE.Vector3(2000, 750, 0)
        update(camera, 1)
        expect(geometry.drawRange.count).toBe(Infinity)
        update(camera, .65)
        expect(geometry.drawRange.count).toBe(geometry.index!.count - kit.box.index!.count)
        expect(metal.visible).toBe(false)
        update(camera, 1)
        expect(wood.geometry).toBe(geometry)
        expect(geometry.drawRange.count).toBe(Infinity)
        expect(metal.visible).toBe(true)
        owner.dispose(); kit.destroy()
    })

    it.each([createFortCamp, createCastle])('マップ交換時に本陣専用の形だけを一度解放する', build => {
        const kit: ModelKit = makeKit()
        const fort = build({ owner: 'player', x: 0, y: 0, groundHeight: 0, front: 1 } as Fort, kit)
        const disposed = vi.fn(), shared = vi.fn()
        const unique = new Set<THREE.BufferGeometry>()
        fort.group.traverse(o => {
            if (o instanceof THREE.Mesh && o.layers.isEnabled(0)) unique.add(o.geometry)
        })
        for (const geometry of unique) geometry.addEventListener('dispose', disposed)
        kit.box.addEventListener('dispose', shared)
        fort.destroy()
        expect(disposed).toHaveBeenCalledTimes(unique.size)
        expect(shared).not.toHaveBeenCalled()
        kit.destroy()
        expect(disposed).toHaveBeenCalledTimes(unique.size)
    })
})
