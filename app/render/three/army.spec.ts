import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import type { Arrow, Soldier } from '../../types/game'
import { createArmyRenderer, type ArmyRenderer } from './army'
import { createArmyVisibility, type ArmyView } from './armyVisibility'
import { gaitOffset, packPose, poseRows, troopSeed } from './troopVariation'
import { buildTroop } from './troopMesh'
import { rigs, troops } from './troopRig'
import { launchSocket } from './troopMotion'
import { GUARD_LOD } from './guard'
import { InstanceBuffer } from './instanceBuffer'

const empty = new Set<number>()
const soldier = (id: number, options: Partial<Soldier> = {}): Soldier =>
    ({
        id,
        owner: 'player',
        type: 'pikeman',
        x: 0,
        y: 0,
        heading: 0,
        state: 'hold',
        moving: false,
        elapsedTime: 0,
        deathTime: 0,
        swing: 0,
        aim: 0,
        squadId: 1,
        vx: 0,
        vy: 0,
        gait: 0,
        arrows: 10,
        ...options,
    }) as Soldier
function view(): ArmyView {
    const camera = new THREE.PerspectiveCamera(50, 1, 1, 5000)
    camera.position.set(0, 120, 200)
    camera.lookAt(0, 0, 0)
    const light = new THREE.DirectionalLight()
    light.position.set(100, 200, 100)
    light.castShadow = true
    return { camera, light, viewportHeight: 800 }
}
const renderers: ArmyRenderer[] = []
function renderer() {
    const result = createArmyRenderer(new THREE.Scene())
    renderers.push(result)
    return result
}
afterEach(() => {
    for (const r of renderers) r.destroy()
    renderers.length = 0
})
function update(
    r: ArmyRenderer,
    soldiers: Soldier[],
    options: { view?: ArmyView; time?: number; ground?: number; selected?: Set<number>; leaders?: Set<number> } = {},
) {
    r.update(
        soldiers,
        [],
        [],
        () => options.ground ?? 0,
        options.time ?? 1,
        options.time ?? 1,
        options.selected ?? empty,
        options.leaders ?? empty,
        empty,
        options.view,
    )
}
const activeMeshes = (r: ArmyRenderer) => r.group.children.filter((m) => m.visible) as THREE.InstancedMesh[]

const bodies = (r: ArmyRenderer) =>
    r.group.children.filter(
        (m) => m.visible && (m as THREE.Mesh).geometry.getAttribute('guardRoot'),
    ) as THREE.Mesh<THREE.InstancedBufferGeometry>[]
describe('army visibility and skeletal streams', () => {
    it('uses idle time for CPU preparation only and cancels pending work on disposal', () => {
        let work: IdleRequestCallback
        const request = vi.fn((callback: IdleRequestCallback) => {
            work = callback
            return 42
        })
        const cancel = vi.fn()
        vi.stubGlobal('requestIdleCallback', request)
        vi.stubGlobal('cancelIdleCallback', cancel)
        try {
            const r = renderer(),
                v = view()
            v.camera.position.set(0, 5, 1500)
            v.camera.lookAt(0, 5, 0)
            v.guardDetail = true
            update(r, [soldier(1)], { view: v })
            const children = r.group.children.length
            expect(request).toHaveBeenCalledTimes(1)
            work!({ timeRemaining: () => 0, didTimeout: false })
            work!({ timeRemaining: vi.fn(() => 0).mockReturnValueOnce(10), didTimeout: false })
            expect(request).toHaveBeenCalledTimes(3)
            expect(r.group.children).toHaveLength(children)
            expect(bodies(r)[0]!.geometry.name).toBe('human-pikeman:lod4')
            renderers.pop()!.destroy()
            expect(cancel).toHaveBeenCalledWith(42)
        } finally {
            vi.unstubAllGlobals()
        }
    })
    it('culls before allocating and repacks the current 5000 poses when the camera moves', () => {
        const r = renderer(),
            cameraView = view()
        const soldiers = [soldier(1), ...Array.from({ length: 5000 }, (_, i) => soldier(i + 2, { x: 10000 + (i % 10) }))]
        update(r, soldiers, { view: cameraView })
        expect(r.stats.renderedSoldiers).toBe(1)
        expect(r.stats.culledSoldiers).toBe(5000)
        expect(r.stats.matrixCompositions).toBe(0)
        cameraView.camera.position.x = 10000
        cameraView.camera.lookAt(10000, 0, 0)
        update(r, soldiers, { view: cameraView })
        const geometry = bodies(r)[0]!.geometry
        expect(geometry.instanceCount).toBe(5000)
        expect(geometry.getAttribute('guardRoot').getX(4999)).toBe(10009)
        update(r, [soldier(1, { x: 500 })])
        expect(bodies(r)[0]!.geometry.instanceCount).toBe(1)
        expect(bodies(r)[0]!.geometry.getAttribute('guardRoot').getX(0)).toBe(500)
    })
    it('uploads only the original far silhouette for each procedural rig in the overview', () => {
        const r = renderer(),
            v = view()
        v.camera.position.set(0, 5, 1500)
        v.camera.lookAt(0, 5, 0)
        const list = troops.map(({ owner, type }, i) => soldier(i + 1, { owner, type }))
        update(r, list, { view: v })
        expect(r.stats.unitLods).toEqual([0, 0, 0, 0, troops.length])
        let bytes = 0
        for (const rig of troops) {
            const g = bodies(r).find((m) => m.geometry.name === rig.name + ':lod4')!.geometry
            const { geometry: all, ranges } = buildTroop(rig)
            const range = ranges[4]!
            expect(g.drawRange).toEqual({ start: 0, count: range.count })
            expect(g.index!.count).toBe(range.count)
            expect(g.hasAttribute('uv')).toBe(false)
            const offset = all.index!.getX(range.start) - g.index!.getX(0)
            expect(g.index!.array.every((id, i) => id + offset === all.index!.getX(range.start + i))).toBe(true)
            bytes += g.index!.array.byteLength
            for (const key of ['position', 'normal', 'guardJoints', 'color', 'guardSurface']) {
                const attr = g.getAttribute(key),
                    original = all.getAttribute(key)
                expect(attr.count).toBe(original.count - offset)
                expect(attr.array.every((v, i) => v === original.array[offset * original.itemSize + i])).toBe(true)
                bytes += attr.array.byteLength
            }
            all.dispose()
        }
        expect(bytes).toBeLessThan(100_000)
    })
    it('specializes rigid shadows without removing slope blending or the guard’s second joint', () => {
        const r = renderer()
        update(r, [soldier(1), soldier(2, { type: 'infantry' })], { view: view() })
        const shaders = bodies(r).map((mesh) => {
            const material = mesh.customDepthMaterial!
            const { vertexShader, fragmentShader } = THREE.ShaderLib.depth
            const shader = { vertexShader, fragmentShader, uniforms: {} } as Parameters<THREE.Material['onBeforeCompile']>[0]
            material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
            expect(shader.vertexShader).toContain('guardPose.z')
            return {
                key: material.customProgramCacheKey(),
                rigid: shader.vertexShader.includes('#define GUARD_RIGID'),
                joints: mesh.geometry.getAttribute('guardJoints').itemSize,
            }
        })
        expect(new Set(shaders.map((s) => s.key)).size).toBe(2)
        for (const shader of shaders) expect(shader.rigid).toBe(shader.joints === 1)
    })
    it('streams only position and frame on a straight far march, then only orientation on a pivot', () => {
        const r = renderer(),
            v = view()
        v.camera.position.set(0, 5, 600)
        v.camera.lookAt(0, 5, 0)
        const list = Array.from({ length: 260 }, (_, i) => soldier(i + 1, { x: i % 30, heading: 0.3, moving: true, vy: 6 }))
        const draw = () => update(r, list, { view: v })
        draw()
        const g = bodies(r)[0]!.geometry
        const root = g.getAttribute('guardRoot') as THREE.InterleavedBufferAttribute
        const pose = g.getAttribute('guardPose') as THREE.InterleavedBufferAttribute
        expect(g.name).toBe('human-pikeman:lod4')
        expect(root.getX(129)).toBe(9)
        expect(pose.getX(129)).toBeCloseTo(Math.cos(0.3))
        const version = pose.data.version
        root.data.clearUpdateRanges()
        pose.data.clearUpdateRanges()
        for (const s of list) s.y = s.gait = 1.4
        draw()
        expect(r.stats.dirtyPoseBytes).toBe(16 * list.length)
        expect(pose.data.version).toBe(version)
        expect(root.data.updateRanges).toEqual([{ start: 0, count: 4 * list.length }])
        expect(pose.data.updateRanges).toEqual([])
        const moved = root.data.version
        list[16]!.heading = 2
        draw()
        expect(root.data.version).toBe(moved)
        expect(r.stats.shadowChanged).toBe(true)
        expect(r.stats.dirtyPoseBytes).toBe(16)
        expect(pose.data.updateRanges).toEqual([{ start: 64, count: 4 }])
        // Before a GPU upload both buffers must keep their own pending edits.
        list[8]!.heading = -1
        draw()
        expect(pose.data.updateRanges).toEqual([{ start: 32, count: 36 }])
        expect(root.data.updateRanges).toEqual([{ start: 0, count: 4 * list.length }])
        draw()
        expect(r.stats.dirtyPoseBytes).toBe(0)
        expect(r.stats.shadowChanged).toBe(false)
    })
    it('skips unchanged poses between distant pivots and preserves an unsubmitted middle edit', () => {
        const r = renderer(), v = view()
        v.camera.position.set(0, 5, 600)
        v.camera.lookAt(0, 5, 0)
        const list = Array.from({ length: 260 }, (_, i) => soldier(i + 1, { x: i % 30, heading: 0.3 }))
        const draw = () => update(r, list, { view: v })
        draw()
        const pose = bodies(r)[0]!.geometry.getAttribute('guardPose') as THREE.InterleavedBufferAttribute
        pose.data.clearUpdateRanges()
        list[0]!.heading = 1
        list[259]!.heading = 2
        draw()
        expect(pose.data.updateRanges).toEqual([{ start: 0, count: 4 }, { start: 259 * 4, count: 4 }])
        expect(r.stats.dirtyPoseBytes).toBe(32)
        list[128]!.heading = 3
        draw()
        expect(pose.data.updateRanges).toEqual([{ start: 0, count: 260 * 4 }])
        expect(pose.getX(128)).toBeCloseTo(Math.cos(3))
        expect(pose.getW(259)).toBeCloseTo(Math.sin(2))
        r.destroy()
    })
    it('updates elevated shots at range even if the primary frame stays fixed', () => {
        const r = renderer(),
            v = view()
        v.camera.position.set(0, 5, 600)
        v.camera.lookAt(0, 5, 0)
        const archer = soldier(15, { type: 'archer', aim: 0.1, swing: 0.25 })
        update(r, [archer], { view: v })
        const g = bodies(r)[0]!.geometry
        const root = g.getAttribute('guardRoot') as THREE.InterleavedBufferAttribute
        const pose = g.getAttribute('guardPose') as THREE.InterleavedBufferAttribute
        const version = root.data.version,
            row = root.getW(0),
            packed = pose.getY(0)
        expect(g.name).toBe('human-archer:lod4')
        archer.aim = 0.4
        update(r, [archer], { view: v })
        expect(root.getW(0)).toBe(row)
        expect(root.data.version).toBe(version)
        expect(pose.getY(0)).toBe(packed)
        expect(pose.getZ(0)).toBeCloseTo(0.4 / 0.55)
        expect(r.stats.dirtyPoseBytes).toBe(16)
        expect(r.stats.shadowChanged).toBe(true)
    })
    it('shares only identical skinning inputs across shadow seams, preserving far colour indices', () => {
        const r = renderer(),
            v = view()
        const list = troops.map(({ owner, type }, i) => soldier(i + 1, { owner, type }))
        list.push(soldier(list.length + 1, { type: 'infantry' }))
        v.camera.position.set(0, 5, 600)
        v.camera.lookAt(0, 5, 0)
        update(r, list, { view: v })
        expect(r.stats.unitLods[4]).toBe(list.length)
        expect(r.stats.shadowSoldiers).toBe(list.length)
        expect(bodies(r)).toHaveLength(list.length)
        for (const mesh of bodies(r)) {
            const g = mesh.geometry
            const position = g.getAttribute('position')
            const joint = g.getAttribute('guardJoints')
            const inputs = (i: number) => [
                position.getX(i),
                position.getY(i),
                position.getZ(i),
                ...joint.array.subarray(i * joint.itemSize, (i + 1) * joint.itemSize),
            ]
            const body = { ...g.drawRange }
            const ids = () => g.index!.array.slice(g.drawRange.start, g.drawRange.start + g.drawRange.count)
            const colour = ids()
            Reflect.apply(mesh.onBeforeShadow, mesh, [])
            const shadow = ids()
            expect(new Set(shadow).size).toBeLessThan(new Set(colour).size)
            expect(shadow.length).toBe(colour.length)
            expect(Array.from(shadow, inputs)).toEqual(Array.from(colour, inputs))
            Reflect.apply(mesh.onAfterShadow, mesh, [])
            expect(g.drawRange).toEqual(body)
            expect(ids()).toEqual(colour)
        }
    })
    it('keeps rider hysteresis when entering and leaving a distant overview', () => {
        const r = renderer(),
            v = view(),
            rider = soldier(1, { type: 'cavalry' })
        const check = (distance: number, expected: number) => {
            v.camera.position.set(0, 5, distance)
            v.camera.lookAt(0, 5, 0)
            update(r, [rider], { view: v })
            expect(r.stats.unitLods[expected]).toBe(1)
        }
        check(390, 3)
        check(490, 3) // ~17 px, between the 15 px exit and 19 px entry.
        check(1500, 4)
        check(490, 4)
        check(390, 3)
    })
    it('keeps the same equipment and action through the five ranges for all 13 new rigs', () => {
        const r = renderer(),
            v = view()
        v.guardDetail = true
        for (const rig of troops) {
            const s = soldier(15, { owner: rig.owner, type: rig.type, swing: 0.23, aim: 0.3, heading: 1.3 })
            let first
            for (const level of [0, 1, 2, 3, 4, 2, 0]) {
                v.camera.position.set(0, rig.height / 2, ([25, 46, 90, 210, 590][level]! * rig.height) / 7)
                v.camera.lookAt(0, rig.height / 2, 0)
                update(r, [s], { view: v })
                const mesh = bodies(r)[0]!
                expect(bodies(r)).toHaveLength(1)
                expect(mesh.geometry.name).toEqual(rig.name + ':lod' + level)
                expect(mesh.geometry.instanceCount).toBe(1)
                const attr = mesh.geometry.getAttribute('guardPose')
                const row = mesh.geometry.getAttribute('guardRoot').getW(0)
                // Near archers sample two instants as well as two pitches.
                // Compare the action key behind the temporary row at all LODs.
                const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' } as THREE.WebGLProgramParametersWithUniforms
                const material = mesh.material as THREE.Material
                material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
                const atlas = shader.uniforms.guardBones!.value as THREE.DataTexture
                const sources = atlas.userData.contactSources as Float32Array
                const start = atlas.image.height - sources.length
                const source = row < start ? row : sources[row - start]!
                if (row >= start) expect(rig.bow).toBe(true)
                first ??= source
                expect(source).toBe(first)
                expect(attr.getY(0) - (attr.getY(0) % poseRows)).toBe(packPose(troopSeed(s.id), 0))
                expect(attr.getW(0)).toBeCloseTo(Math.sin(s.heading))
                expect(r.stats.unitLods[level]).toBe(1)
            }
        }
    })
    it('preserves both the second pose and the traits in a single float32', () => {
        const packed = new Float32Array(1)
        for (const row of [0, 643, 1871, poseRows - 1]) {
            for (const seed of [troopSeed(1), troopSeed(15), 8191 ^ 0x6db]) {
                packed[0] = packPose(seed, row)
                expect(packed[0]! % poseRows).toBe(row)
                expect(packed[0]! - row).toBe(packPose(seed, 0))
            }
        }
    })
    it('keeps appearance on ID through reordering, disappearance and re-creation without extra batches', () => {
        const r = renderer()
        const list = Array.from({ length: 160 }, (_, i) => soldier(i + 1, { swing: 0.25 }))
        const read = () => {
            const meshes = bodies(r)
            expect(meshes).toHaveLength(1)
            const g = meshes[0]!.geometry
            const attr = g.getAttribute('guardPose')
            return Array.from({ length: g.instanceCount }, (_, i) => attr.getY(i))
        }
        update(r, list)
        const codes = read()
        expect(new Set(codes).size).toBeGreaterThan(140)
        update(r, list.slice().reverse())
        expect(read()).toEqual(codes.slice().reverse())
        expect(r.stats.dirtyPoseBytes).toBe(32 * list.length)
        update(r, [])
        update(
            r,
            list.map((s) => ({ ...s })),
        )
        expect(read()).toEqual(codes)
        update(r, list)
        expect(r.stats.dirtyPoseBytes).toBe(0)
    })
    it('preserves the bow elevation and the slope row when packing a non-default appearance', () => {
        const r = renderer()
        const id = 15
        for (const s of [
            soldier(id, { type: 'archer', state: 'fight', aim: 0.25, swing: 0.3 }),
            soldier(id, { type: 'infantry', moving: true, vy: 6 }),
        ]) {
            const sample = (id: number) => {
                r.update(
                    [{ ...s, id, gait: id === 1 ? 4.96 * gaitOffset(troopSeed(s.id)) : 0 }],
                    [],
                    [],
                    (_, z) => z * 0.1,
                    2,
                    2,
                    empty,
                    empty,
                    empty,
                )
                const geometry = bodies(r)[0]!.geometry
                const pose = geometry.getAttribute('guardPose')
                return [geometry.getAttribute('guardRoot').getW(0), pose.getY(0) % poseRows, pose.getZ(0)]
            }
            const baseline = sample(1)
            expect(baseline[1]).toBeGreaterThan(0)
            expect(baseline[2]).toBeGreaterThan(0)
            expect(sample(id)).toEqual(baseline)
        }
    })
    it('offsets footfalls by ID and keeps the same phase after a full stride', () => {
        const r = renderer()
        for (const [owner, type, stride] of [
            ['player', 'infantry', 4.96],
            ['cpu', 'archer', (4.96 * 1.5) / 1.75],
            ['player', 'cavalry', 7.4],
            ['cpu', 'scout', (7.4 * 2.1) / 2.4],
        ] as const) {
            const list = [1, 15].map((id) => soldier(id, { owner, type, moving: true, vy: 6 }))
            const sample = () => {
                update(r, list)
                const root = bodies(r)[0]!.geometry.getAttribute('guardRoot')
                return list.map((_, i) => root.getW(i))
            }
            const first = sample()
            expect(first[0]).not.toBe(first[1])
            list[0]!.gait = stride * gaitOffset(troopSeed(15))
            expect(sample()[0]).toBe(first[1])
            list[0]!.gait = list[1]!.gait = stride
            expect(sample()).toEqual(first)
        }
    })
    it('prioritises a central foot soldier over a screen-edge rank of larger riders', () => {
        const r = renderer(),
            v = view()
        v.guardDetail = true
        v.camera.position.set(0, 3.5, 30)
        v.camera.lookAt(0, 3.5, 0)
        const rank = Array.from({ length: 18 }, (_, i) =>
            soldier(i + 1, { type: 'cavalry', x: (i % 2 ? 1 : -1) * 10, y: 2 }),
        )
        update(r, [...rank, soldier(20)], { view: v })
        expect(bodies(r).some((m) => m.geometry.name === 'human-pikeman:lod0')).toBe(true)
        expect(r.stats.unitLods[0]).toBe(2)
    })

    it('orders equal scores by soldier ID and fades out contacts tied with the first excluded soldier', () => {
        const r = renderer(),
            v = view()
        v.guardDetail = true
        v.camera.position.set(0, 3.5, 24)
        v.camera.lookAt(0, 3.5, 0)
        const list = Array.from({ length: 20 }, (_, i) => soldier(20 - i))
        const draw = () => r.update(list, [], [], (x) => 0.15 * x, 1, 1, empty, empty, empty, v)
        draw()
        const ids = (level: number) => {
            const geometry = bodies(r).find((m) => m.geometry.name === 'human-pikeman:lod' + level)!.geometry
            const pose = geometry.getAttribute('guardPose')
            return Array.from({ length: geometry.instanceCount }, (_, i) => pose.getY(i))
        }
        const packed = (id: number) => packPose(troopSeed(id), 0)
        expect(ids(0)).toEqual([2, 1].map(packed))
        expect(ids(1)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(packed))
        // No positive fade on the first frame. With hysteresis the selected
        // soldiers then move ahead of the tie and receive twelve dynamic rows.
        expect(r.stats.dirtyPoseBytes).toBe(list.length * 32)
        draw()
        expect(r.stats.dirtyPoseBytes).toBe(12 * (32 + 32 * 12 * 2))
        draw()
        expect(r.stats.dirtyPoseBytes).toBe(0)
    })

    it('shares both close limits across armies, keeps scouts separate, and honours low quality and fog', () => {
        const r = renderer(),
            v = view()
        v.camera.position.set(0, 4, 23)
        v.camera.lookAt(0, 4, 0)
        v.guardDetail = true
        const list = Array.from({ length: 260 }, (_, i) =>
            soldier(i, { owner: troops[i % 13]!.owner, type: troops[i % 13]!.type }),
        )
        update(r, list, { view: v })
        expect(r.stats.unitLods).toEqual([GUARD_LOD.high, GUARD_LOD.close - GUARD_LOD.high, 260 - GUARD_LOD.close, 0, 0])
        v.guardDetail = false
        update(r, list, { view: v })
        expect(r.stats.unitLods).toEqual([0, 0, 260, 0, 0])
        expect(bodies(r)).toHaveLength(13)
        expect(bodies(r).every((m) => m.geometry.instanceCount === 20)).toBe(true)
        v.guardDetail = true
        r.update(list, [], [], () => 0, 2, 2, empty, empty, empty, v, { soldier: (s) => s.type === 'scout', at: () => true })
        expect(r.stats.renderedSoldiers).toBe(40)
        expect(bodies(r).every((m) => m.geometry.name.includes('scout'))).toBe(true)
        expect(r.stats.unitLods[0]! + r.stats.unitLods[1]!).toBe(GUARD_LOD.close)
    })
    it('does not resend unchanged poses, and tracks selection, terrain, flags and translated archers', () => {
        const r = renderer(),
            s = soldier(1, { type: 'archer', heading: 1.3, moving: true, vx: 7 })
        const ids = new Set([1])
        update(r, [s], { leaders: ids, selected: ids })
        expect(activeMeshes(r)).toHaveLength(3)
        update(r, [s], { leaders: ids, selected: ids })
        expect(r.stats.dirtyPoseBytes + r.stats.dirtyMatrixBytes).toBe(0)
        const g = bodies(r)[0]!.geometry,
            root = g.getAttribute('guardRoot'),
            pose = g.getAttribute('guardPose')
        expect(root.array).toBe(pose.array)
        const initial = root.getW(0)
        s.x = 13
        s.gait = 2
        update(r, [s], { leaders: ids, ground: 7 })
        expect(r.stats.matrixWrites).toBeGreaterThan(0)
        expect(r.stats.dirtyPoseBytes).toBe(32)
        expect(root.getW(0)).not.toBe(initial)
        expect(root.getX(0)).toBe(13)
        expect(root.getY(0)).toBeCloseTo(7.025)
        expect(pose.getX(0)).toBeCloseTo(Math.cos(1.3))
        update(r, [])
        s.x = 24
        s.heading = 0.4
        s.swing = 0.2
        s.aim = 0.3
        update(r, [s])
        expect(activeMeshes(r)).toHaveLength(1)
        expect(root.getX(0)).toBe(24)
        expect(pose.getX(0)).toBeCloseTo(Math.cos(0.4))
        expect(pose.getZ(0)).toBeGreaterThan(0)
    })
    it('invalidates only for changes in shadow-casting streams, including the last banner', () => {
        const r = renderer(),
            v = view()
        v.camera.position.set(0, 4, 230)
        v.camera.lookAt(0, 4, 0)
        const near = soldier(1),
            far = soldier(2, { y: -1100 })
        const render = (leaders = empty, selected = empty) => update(r, [near, far], { view: v, leaders, selected })
        render()
        expect(r.stats.shadowChanged).toBe(true)
        expect(r.stats.shadowTriangles).toBe(121)
        far.x += 4
        render(empty, new Set([near.squadId]))
        expect(r.stats.guardChanged).toBe(true)
        expect(r.stats.matrixWrites).toBeGreaterThan(0)
        expect(r.stats.shadowChanged).toBe(false)
        near.heading = 1
        render()
        expect(r.stats.shadowChanged).toBe(true)
        render(new Set([near.id]))
        expect(r.stats.shadowChanged).toBe(true)
        render()
        expect(r.stats.shadowChanged).toBe(true)
        render()
        expect(r.stats.shadowChanged).toBe(false)
        update(r, [], { view: v })
        expect(r.stats.shadowChanged).toBe(true)
        expect(r.stats.shadowTriangles).toBe(0)
    })
    it('starts the last airborne shaft at its owner’s nock and rejoins the unmodified tower trajectory', () => {
        const r = renderer()
        for (const owner of ['player', 'cpu'] as const) {
            const s = soldier(15, { owner, type: 'archer', state: 'fight', heading: 1.3, aim: 0.91, swing: 0.7, arrows: 0 })
            const arrow: Arrow = {
                owner,
                targetId: 1,
                constructionId: -1,
                blocked: false,
                damage: 1,
                fromX: 1.6,
                fromY: 0,
                fromZ: 5.2,
                toX: 40,
                toY: 12,
                peak: 10,
                duration: 1,
                time: 0,
                release: { id: s.id, x: s.x, y: s.y, heading: s.heading, aim: s.aim },
            }
            const draw = () => {
                r.update([s], [arrow], [], () => 3, 1, 1, empty, empty, empty)
                const flying = activeMeshes(r).find((m) => m.geometry.name === 'arrow:prop')!
                const matrix = new THREE.Matrix4()
                flying.getMatrixAt(0, matrix)
                return matrix
            }
            const expected = launchSocket(rigs[owner].archer, s, 3.025)
            const first = draw()
            expect(new THREE.Vector3(0, 0, -2.4).applyMatrix4(first).distanceTo(expected.nock)).toBeLessThan(0.00001)
            expect(new THREE.Vector3(0, 0, 1).transformDirection(first).distanceTo(expected.axis)).toBeLessThan(0.00001)
            s.heading = -1
            expect(draw()).toEqual(first)
            arrow.time = 0.25
            const joined = draw()
            delete arrow.release
            expect(draw()).toEqual(joined)
        }
    })
    it('refreshes for visible arrows and their removal but ignores hidden arrows', () => {
        const r = renderer()
        const arrow: Arrow = {
            owner: 'player',
            targetId: 1,
            constructionId: 0,
            blocked: false,
            damage: 1,
            fromX: 10,
            fromY: 20,
            fromZ: 4,
            toX: 30,
            toY: 20,
            peak: 6,
            duration: 1,
            time: 0.1,
        }
        const render = (visible: boolean) => {
            r.update([], [arrow], [], () => 0, 1, 1, empty, empty, empty, undefined, {
                at: () => visible,
                soldier: () => true,
            })
            return r.stats.shadowChanged
        }
        expect(render(true)).toBe(true)
        expect(render(true)).toBe(false)
        arrow.time = 0.2
        expect(render(true)).toBe(true)
        expect(render(false)).toBe(true)
        arrow.time = 0.25
        expect(render(false)).toBe(false)
    })
    it('restores the body after drawing its shadow, including after buffer growth', () => {
        const r = renderer(),
            v = view(),
            list = Array.from({ length: 600 }, (_, i) => soldier(i))
        update(r, list, { view: v })
        const body = bodies(r)[0]!,
            range = { ...body.geometry.drawRange }
        expect(body.geometry.instanceCount).toBe(600)
        Reflect.apply(body.onBeforeShadow, body, [])
        expect(body.geometry.drawRange.count).toBeLessThan(range.count)
        expect(body.geometry.drawRange.start + body.geometry.drawRange.count).toBe(body.geometry.index!.count)
        Reflect.apply(body.onAfterShadow, body, [])
        expect(body.geometry.drawRange).toEqual(range)
    })
    it('moves visible distant soldiers to non-shadow batches, then restores near shadows', () => {
        const r = renderer(),
            v = view(),
            s = soldier(1)
        update(r, [s], { view: v, leaders: new Set([1]) })
        expect(r.stats.shadowSoldiers).toBe(1)
        v.camera.position.set(0, 600, 1600)
        v.camera.lookAt(0, 0, 0)
        update(r, [s], { view: v, leaders: new Set([1]) })
        expect(r.stats.renderedSoldiers).toBe(1)
        expect(r.stats.shadowSoldiers).toBe(0)
        expect(activeMeshes(r).every((m) => !m.castShadow)).toBe(true)
        v.camera.position.set(0, 120, 200)
        v.camera.lookAt(0, 0, 0)
        update(r, [s], { view: v })
        expect(r.stats.shadowSoldiers).toBe(1)
        expect(activeMeshes(r).every((m) => m.castShadow)).toBe(true)
    })

    it('retains falling and sinking corpses, but does not upload non-finite removal poses', () => {
        const r = renderer(),
            s = soldier(1, { state: 'dead', deathTime: 0 })
        update(r, [s], { view: view(), time: 0.1 })
        expect(r.stats.renderedSoldiers).toBe(1)
        update(r, [s], { time: 6 })
        expect(r.stats.dirtyPoseBytes).toBeGreaterThan(0)
        expect(bodies(r)[0]!.geometry.getAttribute('guardRoot').getY(0)).toBeCloseTo(0.025 - 2.2)
        s.deathTime = -Infinity
        update(r, [s])
        expect(r.stats.renderedSoldiers).toBe(0)
        expect(activeMeshes(r)).toHaveLength(0)
    })
})

describe('conservative bounds and shadow selection', () => {
    function orthographicView() {
        const v = view()
        const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, 1, 1000)
        camera.position.set(0, 100, 0)
        camera.up.set(0, 0, -1)
        camera.lookAt(0, 0, 0)
        v.camera = camera
        // Shadows travel toward -X, so a soldier outside the right edge can cast into view.
        v.light.position.set(100, 100, 0)
        return v
    }
    it('draws only the visible prefix in colour and the entire batch in shadow, even after growing it', () => {
        const r = renderer(),
            v = orthographicView()
        const offscreen = Array.from({ length: 140 }, (_, i) => soldier(i + 1, { x: 29 }))
        const on = soldier(201),
            edge = soldier(202, { x: 20 })
        const list = [...offscreen, on, edge]
        const render = () => update(r, list, { view: v, ground: 20 })
        render()
        expect(r.stats.renderedSoldiers).toBe(142)
        expect(r.stats.shadowSoldiers).toBe(142)
        expect(r.stats.shadowOnlySoldiers).toBe(140)
        expect(bodies(r)).toHaveLength(1)
        const mesh = bodies(r)[0]!
        const g = mesh.geometry
        const check = (n: number) => {
            expect(g.instanceCount).toBe(n)
            const range = { ...g.drawRange }
            Reflect.apply(mesh.onBeforeShadow, mesh, [])
            expect(g.instanceCount).toBe(142)
            expect(g.drawRange.count).toBeLessThan(range.count)
            Reflect.apply(mesh.onAfterShadow, mesh, [])
            expect(g.instanceCount).toBe(n)
            expect(g.drawRange).toEqual(range)
        }
        check(2)
        const root = g.getAttribute('guardRoot')
        expect([root.getX(0), root.getX(1), root.getX(2)]).toEqual([0, 20, 29])
        expect(g.getAttribute('guardPose').getY(2)).toBe(packPose(troopSeed(1), 0))
        render()
        expect(r.stats.dirtyPoseBytes).toBe(0)
        expect(r.stats.guardChanged).toBe(false)
        on.x = edge.x = 29
        render()
        check(0)
        expect(mesh.visible && mesh.castShadow).toBe(true)
        offscreen[0]!.x = 1
        render()
        check(1)
        expect(root.getX(0)).toBe(1)
        v.light.castShadow = false
        render()
        expect(r.stats.shadowOnlySoldiers).toBe(0)
        expect(r.stats.renderedSoldiers).toBe(1)
        expect(bodies(r)[0]!.castShadow).toBe(false)
    })
    it('reuses only exact coordinates from the previous frame and still sinks bodies', () => {
        const visibility = createArmyVisibility(),
            v = view()
        v.surfaceKey = {}
        const at = vi.fn((x: number, y: number) => 10 + x + y)
        const a = soldier(1),
            b = soldier(2, { x: 1 })
        const prepare = (list: Soldier[], time = 1) => visibility.prepare(list, at, time, () => 2, v)
        prepare([a, b])
        a.state = 'dead'
        b.y = 1e-8
        prepare([a, b], 6)
        expect(at).toHaveBeenCalledTimes(3)
        expect(visibility.baseY(0)).toBeCloseTo(10.025 - 2.2)
        expect(visibility.ground(1)).toBe(11 + 1e-8)
        prepare([b, a])
        expect(visibility.ground(0)).toBe(11 + 1e-8)
        expect(visibility.ground(1)).toBe(10)
        prepare([b])
        prepare([b, a])
        expect(at).toHaveBeenCalledTimes(6)
        prepare([b, a, soldier(3), soldier(4), soldier(5)])
        expect(visibility.ground(0)).toBe(11 + 1e-8)
        expect(visibility.ground(4)).toBe(10)
    })
    it('resamples on a world change, a dynamic bridge deck, its removal and a different sampler', () => {
        const visibility = createArmyVisibility(),
            v = view()
        const list = [soldier(1)]
        let height = 0
        const at = () => height
        const ground = (sample = at) => {
            visibility.prepare(list, sample, 1, () => 2, v)
            return visibility.ground(0)
        }
        v.surfaceKey = {}
        expect(ground()).toBe(0)
        const nextWorld = {}
        v.surfaceKey = nextWorld
        height = 1
        expect(ground()).toBe(1)
        delete v.surfaceKey
        height = 4
        expect(ground()).toBe(4)
        height = 5
        expect(ground()).toBe(5)
        v.surfaceKey = nextWorld
        height = 1
        expect(ground()).toBe(1)
        expect(ground(() => 7)).toBe(7)
    })
    it('keeps an offscreen caster whose swept shadow reaches the image, but rejects unrelated cells', () => {
        const visibility = createArmyVisibility(),
            v = orthographicView()
        const soldiers = [soldier(1, { x: 20 }), soldier(2, { x: 1000 })]
        visibility.prepare(
            soldiers,
            () => 20,
            1,
            () => 2,
            v,
        )
        expect(visibility.classify(soldiers[0]!, 0, 8)).toBe(3)
        expect(visibility.classify(soldiers[1]!, 1, 8)).toBe(0)
        v.light.castShadow = false
        visibility.prepare(
            soldiers,
            () => 20,
            1,
            () => 2,
            v,
        )
        expect(visibility.classify(soldiers[0]!, 0, 8)).toBe(0)
    })
    it('includes long weapons/flags crossing the image edge and elevated terrain', () => {
        const visibility = createArmyVisibility(),
            v = orthographicView()
        v.light.castShadow = false
        const soldiers = [soldier(1, { x: 20 }), soldier(2, { x: -200 })]
        visibility.prepare(
            soldiers,
            () => 40,
            1,
            () => 30,
            v,
        )
        expect(visibility.classify(soldiers[0]!, 0, 8)).toBe(1)
        expect(visibility.classify(soldiers[1]!, 1, 8)).toBe(0)
    })
    it('rejects the empty corner of the swept box, preserving filtered edges and grazing light', () => {
        const visibility = createArmyVisibility(),
            v = orthographicView()
        const s = soldier(1, { x: 55 })
        const classify = () => {
            visibility.prepare(
                [s],
                () => 20,
                1,
                () => 16,
                v,
            )
            return visibility.classify(s, 0, 8)
        }
        // At y=-6 the furthest projected point reaches x=55-26-16*sqrt(2).
        expect(classify()).toBe(3)
        s.x = 59
        expect(classify()).toBe(0)
        v.light.shadow.normalBias = 1
        expect(classify()).toBe(3)
        v.light.shadow.normalBias = 0
        v.light.shadow.mapSize.setScalar(16)
        expect(classify()).toBe(3)
        v.light.shadow.mapSize.setScalar(512)
        v.shadowFloor = -8
        expect(classify()).toBe(3)
        v.shadowFloor = 0
        v.light.position.set(100, 0, 0)
        expect(classify()).toBe(3)
        v.light.position.set(-100, 100, 0)
        expect(classify()).toBe(0)
    })
    it('keeps rays hitting the visible floor from all four directions at different elevations', () => {
        const visibility = createArmyVisibility()
        const v = orthographicView()
        const s = soldier(1)
        for (const dx of [-1, 1]) {
            for (const dz of [-1, 1]) {
                for (const height of [18, 35]) {
                    v.light.position.set(dx, 1, dz)
                    // The tip at (-3,-3) relative to the caster is within its radius.
                    // Its shadow reaches the floor at the camera corner (9,9).
                    s.x = dx * (9 + height + 3)
                    s.y = dz * (9 + height + 3)
                    visibility.prepare(
                        [s],
                        () => height,
                        1,
                        () => 5,
                        v,
                    )
                    expect(visibility.classify(s, 0, 8)).toBe(3)
                }
            }
        }
    })
    it('skips sphere tests inside the view while preserving each height and its shadow history', () => {
        const visibility = createArmyVisibility(),
            v = view()
        const soldiers = [soldier(1), soldier(2, { x: 6 })]
        const classify = (z: number) => {
            v.camera.position.set(0, 0, z)
            v.camera.lookAt(0, 0, 0)
            visibility.prepare(
                soldiers,
                () => 0,
                1,
                () => 8,
                v,
            )
            return soldiers.map((s, i) => visibility.classify(s, i, i ? 4 : 5))
        }
        const spheres = vi.spyOn(THREE.Frustum.prototype, 'intersectsSphere')
        try {
            // Only the taller unit reaches the six-pixel entry threshold.
            expect(classify(650)).toEqual([2, 1])
            expect(classify(790)).toEqual([2, 1])
            expect(classify(540)).toEqual([2, 2])
            expect(classify(790)).toEqual([2, 2])
            expect(spheres).not.toHaveBeenCalled()
            v.light.castShadow = false
            expect(classify(790)).toEqual([1, 1])
            v.light.castShadow = true
            expect(classify(790)).toEqual([1, 1])
            soldiers[1]!.x = 302
            expect(classify(650)[0]).toBe(2)
            expect(spheres).toHaveBeenCalled()
        } finally {
            spheres.mockRestore()
        }
    })
    it('keeps individual checks when one visible cell straddles shadow range', () => {
        const visibility = createArmyVisibility(),
            v = view()
        const soldiers = [soldier(1), soldier(2, { y: 80 })]
        v.camera.position.set(0, 0, 880)
        v.camera.lookAt(0, 0, 0)
        visibility.prepare(
            soldiers,
            () => 0,
            1,
            () => 8,
            v,
        )
        expect(visibility.cellCount).toBe(1)
        expect(soldiers.map((s, i) => visibility.classify(s, i, 8))).toEqual([1, 2])
    })
    it('uses hysteresis at the shadow distance boundary', () => {
        const visibility = createArmyVisibility(),
            v = orthographicView(),
            s = soldier(1)
        const classify = (distance: number) => {
            v.camera.position.set(0, distance, 0)
            v.camera.lookAt(0, 0, 0)
            visibility.prepare(
                [s],
                () => 0,
                1,
                () => 10,
                v,
            )
            return visibility.classify(s, 0, 8)
        }
        expect(classify(800)).toBe(2)
        expect(classify(900)).toBe(2)
        expect(classify(980)).toBe(1)
        expect(classify(900)).toBe(1)
        expect(classify(800)).toBe(2)
        v.unitDistance = 0.7
        expect(classify(800)).toBe(1)
        v.unitDistance = 1
        expect(classify(800)).toBe(2)
    })
})

describe('instance uploads', () => {
    it('writes the same affine joint transform as Three.js for a translated, rotated and scaled unit', () => {
        const geometry = new THREE.BoxGeometry(),
            material = new THREE.MeshBasicMaterial()
        const buffer = new InstanceBuffer(new THREE.Group(), geometry, material, true, 0, 1)
        const base = new THREE.Matrix4()
            .makeRotationFromEuler(new THREE.Euler(-0.83, 2.4, 0.31))
            .scale(new THREE.Vector3(0.43, 0.43, 0.43))
            .setPosition(-240, 17, 385)
        const pivot = new THREE.Vector3(1.2, 7.8, 0.2)
        for (const [i, rx] of [0, -0.58, 1.03].entries()) {
            const expected = base
                .clone()
                .multiply(new THREE.Matrix4().makeRotationX(rx).setPosition(pivot.x, pivot.y + 0.24, pivot.z + 1.2))
            expect(buffer.writeJoint(i, base, i, base, pivot, 0.24, 1.2, rx)).toBe(true)
            expect(buffer.writeJoint(i, base, i, base, pivot, 0.24, 1.2, rx)).toBe(false)
            const matrix = new THREE.Matrix4()
            buffer.mesh.getMatrixAt(i, matrix)
            expect(matrix.elements).toEqual(expected.elements.map(Math.fround))
        }
        buffer.dispose()
        geometry.dispose()
        material.dispose()
    })

    it('retains pending dirty spans across updates, grows without losing data, and clears draw counts', () => {
        const geometry = new THREE.BoxGeometry(),
            material = new THREE.MeshBasicMaterial(),
            group = new THREE.Group()
        const buffer = new InstanceBuffer(group, geometry, material, false, 0, 2)
        const a = new THREE.Matrix4().makeTranslation(1, 2, 3)
        buffer.write(0, a.elements)
        buffer.finish(1)
        buffer.write(1, new THREE.Matrix4().makeTranslation(4, 5, 6).elements)
        buffer.finish(2)
        expect(buffer.mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 32 }])
        buffer.write(5, a.elements)
        buffer.finish(6)
        const matrix = new THREE.Matrix4()
        buffer.mesh.getMatrixAt(0, matrix)
        expect(matrix.elements).toEqual(a.elements)
        expect(group.children).toHaveLength(1)
        const version = buffer.mesh.instanceMatrix.version
        expect(buffer.write(0, a.elements)).toBe(false)
        expect(buffer.finish(1)).toBe(0)
        expect(buffer.mesh.instanceMatrix.version).toBe(version)
        buffer.finish(0)
        expect(buffer.mesh.visible).toBe(false)
        buffer.dispose()
        geometry.dispose()
        material.dispose()
    })
})
