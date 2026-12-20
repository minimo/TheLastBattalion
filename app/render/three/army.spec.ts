import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { Soldier } from '../../types/game'
import { createArmyRenderer, type ArmyRenderer } from './army'
import { createArmyVisibility, type ArmyView } from './armyVisibility'
import { troops } from './troopRig'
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
    it('keeps the same equipment and action through the five ranges for all 13 new rigs', () => {
        const r = renderer(),
            v = view()
        v.guardDetail = true
        for (const rig of troops) {
            const s = soldier(1, { owner: rig.owner, type: rig.type, swing: 0.23, aim: 0.3, heading: 1.3 })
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
                first ??= attr.getX(0)
                expect(attr.getX(0)).toBe(first)
                expect(attr.getW(0)).toBeCloseTo(Math.sin(s.heading))
                expect(r.stats.unitLods[level]).toBe(1)
            }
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
        const initial = pose.getX(0)
        s.x = 13
        s.gait = 2
        update(r, [s], { leaders: ids, ground: 7 })
        expect(r.stats.matrixWrites).toBeGreaterThan(0)
        expect(r.stats.dirtyPoseBytes).toBe(32)
        expect(pose.getX(0)).not.toBe(initial)
        expect(root.getX(0)).toBe(13)
        expect(root.getY(0)).toBeCloseTo(7.025)
        expect(root.getW(0)).toBeCloseTo(Math.cos(1.3))
        update(r, [])
        s.x = 24
        s.heading = 0.4
        s.swing = 0.2
        s.aim = 0.3
        update(r, [s])
        expect(activeMeshes(r)).toHaveLength(1)
        expect(root.getX(0)).toBe(24)
        expect(root.getW(0)).toBeCloseTo(Math.cos(0.4))
        expect(pose.getZ(0)).toBeGreaterThan(0)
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
        expect(visibility.classify(soldiers[0]!, 0, 2, 8)).toBe(2)
        expect(visibility.classify(soldiers[1]!, 1, 2, 8)).toBe(0)
        v.light.castShadow = false
        visibility.prepare(
            soldiers,
            () => 20,
            1,
            () => 2,
            v,
        )
        expect(visibility.classify(soldiers[0]!, 0, 2, 8)).toBe(0)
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
        expect(visibility.classify(soldiers[0]!, 0, 30, 8)).toBe(1)
        expect(visibility.classify(soldiers[1]!, 1, 30, 8)).toBe(0)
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
            return visibility.classify(s, 0, 10, 8)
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
