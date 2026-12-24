import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Soldier } from '../../app/types/game'
import { createArmyRenderer } from '../../app/render/three/army'
import { packPose, troopSeed } from '../../app/render/three/troopVariation'
import { shadowIndex } from '../../app/render/three/troopShadow'
import { GUARD_LOD, GuardMotion } from '../../app/render/three/guard'
import { createGuardCore, guardModel, type loadGuard } from '../../app/render/three/guardModel'

const source = readFileSync(new URL('../../public/assets/units/guard/guard.bin', import.meta.url))
const model = () => {
    const core = createGuardCore()
    const hd = guardModel(
        Uint8Array.from(source).buffer,
        new THREE.Texture(),
        new THREE.Texture(),
        new THREE.Texture(),
        core,
    )
    return {
        ...hd,
        core,
        clips: core.clips,
        poses: core.poses,
        dispose() {
            hd.dispose()
            core.dispose()
        },
    }
}
const soldier = (id: number, options: Partial<Soldier> = {}) =>
    ({
        id,
        owner: 'player',
        type: 'infantry',
        x: 0,
        y: 0,
        heading: 0,
        state: 'hold',
        moving: false,
        hp: 100,
        deathTime: 0,
        swing: 0,
        attackTimer: 1,
        aim: 0,
        squadId: 1,
        vx: 0,
        vy: 0,
        gait: 0,
        ...options,
    }) as Soldier
const flat = () => 0
const empty = new Set<number>()
const renderers: ReturnType<typeof createArmyRenderer>[] = []
afterEach(() => {
    for (const r of renderers) r.destroy()
    renderers.length = 0
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})
function setup(loader: typeof loadGuard = async () => model()) {
    const r = createArmyRenderer(new THREE.Scene(), loader)
    renderers.push(r)
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 1, 3000)
    const light = new THREE.DirectionalLight()
    light.position.set(100, 200, 100)
    light.castShadow = true
    const view = { camera, light, viewportHeight: 720, guardDetail: true }
    const update = (list: Soldier[], distance = 30, time = 2, ids = empty) => {
        camera.position.set(0, 3.5, distance)
        camera.lookAt(0, 3.5, 0)
        r.update(list, [], [], flat, time, time, ids, ids, empty, view)
    }
    const visible = () => r.group.children.filter((child) => child.visible) as THREE.Mesh<THREE.InstancedBufferGeometry>[]
    return { r, update, visible, view }
}

describe('guard animation atlas', () => {
    it('keeps coincident shadow vertices separate when either joint or the blend differs', () => {
        const g = new THREE.BufferGeometry()
        g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(15), 3))
        g.setAttribute('guardJoints', new THREE.Uint8BufferAttribute([1, 2, 80, 3, 2, 80, 1, 3, 80, 1, 2, 81, 1, 2, 80], 3))
        g.setIndex([4, 1, 2, 0, 1, 2, 4, 2, 3])
        const result = shadowIndex(g, { start: 3, count: 6 }, false)
        expect(result.index).toBe(g.index)
        expect([...result.index.array]).toEqual([4, 1, 2, 0, 1, 2, 0, 2, 3])
        g.dispose()
    })
    it('keeps the five levels and both shadow silhouettes on one rig', () => {
        const asset = model()
        const [high, medium, shadow] = asset.ranges
        expect(high!.count / 3).toBe(5368)
        expect(medium!.count / 3).toBeLessThanOrEqual(2500)
        expect(shadow!.count / 3).toBeLessThanOrEqual(320)
        const core = asset.core
        expect(core.ranges.map((r) => r.count / 3)).toEqual([788, 361, 128])
        const colors = core.geometry.getAttribute('color')
        const enamel = new THREE.Color(0x203766),
            ivory = new THREE.Color(0xe6dfbd)
        for (const range of core.ranges) {
            const index = core.geometry.index!
            const palette = new Set<number>(),
                bones = new Set<number>()
            const uv = core.geometry.getAttribute('uv'),
                joints = core.geometry.getAttribute('guardJoints')
            let bottom = Infinity
            for (let i = range.start; i < range.start + range.count; i++) {
                const j = index.getX(i)
                const tile = Math.floor(uv.getX(j) * 4) + 4 * Math.floor(uv.getY(j) * 4)
                // The palette material uses the single-joint shader path.
                expect(joints.getZ(j)).toBe(0)
                if (joints.getX(j) === 10) {
                    palette.add(tile)
                    if (tile === 10 || tile === 11) {
                        const rgb = new THREE.Color().fromBufferAttribute(colors, j)
                        const expected = tile === 10 ? enamel.clone().multiplyScalar(Math.round(0.84 * 255) / 255) : ivory
                        expect(rgb.r).toBeCloseTo(expected.r, 4)
                        expect(rgb.g).toBeCloseTo(expected.g, 4)
                        expect(rgb.b).toBeCloseTo(expected.b, 4)
                    }
                }
                bones.add(joints.getX(j))
                bottom = Math.min(bottom, core.geometry.getAttribute('position').getY(j))
            }
            // Shield enamel, wing emblem and gold. Sword, helmet, cloth and both boots.
            for (const tile of [10, 11, 3]) expect(palette.has(tile)).toBe(true)
            for (const joint of [1, 4, 7, 10, 16, 19, 20]) expect(bones.has(joint)).toBe(true)
            expect(bottom).toBeCloseTo(0)
        }
        expect(Object.keys(asset.clips)).toHaveLength(22)
        expect(asset.poses.image.width).toBe(63)
        for (const clip of Object.values(asset.clips)) {
            expect(clip.start + clip.frames).toBeLessThan(asset.poses.image.height)
        }
        const joints = asset.geometry.getAttribute('guardJoints')
        for (let i = 0; i < joints.count; i++) {
            if (joints.getX(i) >= 21 || joints.getY(i) >= 21) throw new Error('Joint out of range')
        }
        expect(Math.max(...asset.geometry.index!.array)).toBeLessThan(joints.count)
        asset.dispose()
    })
    it('keeps the shield, wing crest and sword tip in register with the hands on all five levels', () => {
        const asset = model()
        for (const pack of [asset, asset.core]) {
            const { geometry } = pack
            const uv = geometry.getAttribute('uv')
            const joints = geometry.getAttribute('guardJoints')
            const position = geometry.getAttribute('position')
            const builtIn = pack === asset.core
            const surface = geometry.getAttribute('guardSurface')
            for (const range of builtIn ? pack.ranges : pack.ranges.slice(0, 2)) {
                let cloth = false
                const shield = new THREE.Box3(),
                    wings = new THREE.Box3()
                const point = new THREE.Vector3(),
                    tip = new THREE.Vector3(0, -Infinity, 0)
                for (let i = range.start; i < range.start + range.count; i++) {
                    const j = geometry.index!.getX(i)
                    point.fromBufferAttribute(position, j)
                    const joint = joints.getX(j)
                    if (joint === 20 && point.y > tip.y) tip.copy(point)
                    if (surface.getZ(j)) cloth = true
                    if (joint !== 10) continue
                    if (surface.getZ(j) || surface.getW(j)) throw Error('Shield colour varies with ID')
                    const v = builtIn ? uv.getY(j) : 1 - uv.getY(j)
                    const tile = Math.floor(uv.getX(j) * 4) + 4 * Math.floor(v * 4)
                    if (tile === 10) shield.expandByPoint(point)
                    if (tile === 11) wings.expandByPoint(point)
                }
                expect(cloth).toBe(true)
                // The coarse shield includes the border in its enamel surface.
                const center = new THREE.Vector3()
                expect(shield.getCenter(center).distanceTo(new THREE.Vector3(-0.247, 1.054, 0.48))).toBeLessThan(0.012)
                expect(shield.getSize(point).x).toBeGreaterThan(0.48)
                expect(shield.getSize(point).y).toBeGreaterThan(0.73)
                expect(wings.getCenter(center).distanceTo(new THREE.Vector3(-0.247, 1.105, 0.51))).toBeLessThan(0.04)
                expect(wings.getSize(point).x).toBeGreaterThan(0.39)
                expect(tip.distanceTo(new THREE.Vector3(0.497, 1.816, 0.689))).toBeLessThan(0.035)
            }
        }
        asset.dispose()
    })
    it('matches the Blender export to within 1.5 mm after joint and matrix quantization', async () => {
        vi.stubGlobal('self', globalThis)
        vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1 }))
        const bytes = readFileSync(new URL('../../assets/blender/guard/guard-motion.glb', import.meta.url))
        const { scene, animations } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
        const mesh = scene.getObjectByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh
        const mixer = new THREE.AnimationMixer(scene)
        const asset = model()
        const vertices = asset.geometry.getAttribute('position')
        const joints = asset.geometry.getAttribute('guardJoints')
        const { data, width } = asset.poses.image
        const matrix = Float32Array.from(data, THREE.DataUtils.fromHalfFloat)
        const point = new THREE.Vector3(),
            reference = new THREE.Vector3(),
            result = new THREE.Vector3()
        // Multiply by the packed affine rows exactly as the vertex shader does.
        const component = (offset: number) =>
            point.x * matrix[offset]! + point.y * matrix[offset + 1]! + point.z * matrix[offset + 2]! + matrix[offset + 3]!
        let error = 0
        for (const animation of animations) {
            const clip = asset.clips[animation.name as keyof typeof asset.clips]
            const action = mixer.clipAction(animation).setLoop(THREE.LoopOnce, 1)
            action.clampWhenFinished = true
            action.play()
            for (let f = 0; f <= clip.frames; f++) {
                mixer.setTime((animation.duration * f) / clip.frames)
                scene.updateMatrixWorld(true)
                const row = (clip.start + f) * width * 4
                for (let i = 0; i < vertices.count; i++) {
                    point.fromBufferAttribute(vertices, i)
                    const a = row + joints.getX(i) * 12,
                        b = row + joints.getY(i) * 12,
                        weight = joints.getZ(i) / 255
                    for (let j = 0; j < 3; j++) {
                        result.setComponent(j, component(a + j * 4) * (1 - weight) + component(b + j * 4) * weight)
                    }
                    mesh.getVertexPosition(i, reference)
                    error = Math.max(error, result.distanceTo(reference))
                }
            }
            action.stop()
        }
        expect(error).toBeLessThan(0.0015)
        asset.dispose()
    }, 20000)
    it('keeps flat-ground contact through the idle, walk and run cycles at every LOD', () => {
        const asset = model()
        const { data, width } = asset.poses.image
        const matrix = Float32Array.from(data, THREE.DataUtils.fromHalfFloat)
        for (const pack of [asset, asset.core]) {
            const vertices = pack.geometry.getAttribute('position')
            const joints = pack.geometry.getAttribute('guardJoints')
            const index = pack.geometry.index!
            for (const range of pack === asset ? pack.ranges.slice(0, 2) : pack.ranges) {
                const feet = new Set<number>()
                for (let i = range.start; i < range.start + range.count; i++) {
                    const j = index.getX(i)
                    if ([16, 19].includes(joints.getX(j))) feet.add(j)
                }
                for (const name of ['Idle', 'Walk', 'Run'] as const) {
                    const clip = asset.clips[name]
                    for (let f = 0; f <= clip.frames; f++) {
                        const row = (clip.start + f) * width * 4
                        let bottom = Infinity
                        for (const j of feet) {
                            const y = (bone: number) => {
                                const k = row + bone * 12 + 4
                                return (
                                    vertices.getX(j) * matrix[k]! +
                                    vertices.getY(j) * matrix[k + 1]! +
                                    vertices.getZ(j) * matrix[k + 2]! +
                                    matrix[k + 3]!
                                )
                            }
                            bottom = Math.min(
                                bottom,
                                THREE.MathUtils.lerp(y(joints.getX(j)), y(joints.getY(j)), joints.getZ(j) / 255),
                            )
                        }
                        expect(bottom).toBeGreaterThan(-0.002)
                        expect(bottom).toBeLessThan(name === 'Run' ? 0.012 : 0.002)
                    }
                }
            }
        }
        asset.dispose()
    })
    it('samples by distance, slope and heading, with the same foot phase on the two slopes', () => {
        const asset = model(),
            motion = new GuardMotion()
        const s = soldier(1, { moving: true, gait: 1.24, vy: 5 })
        const slope = Math.tan(Math.PI / 18)
        motion.sample(asset.clips, s, 1, (_, z) => (z * slope) / 2)
        expect(motion.row).toBe(asset.clips.Walk.start + 15)
        expect(motion.incline).toBe(asset.clips.WalkUp.start + 15)
        expect(motion.blend).toBeCloseTo(0.5)
        s.weaponReady = 1
        motion.sample(asset.clips, s, 1, (_, z) => (z * slope) / 2)
        expect(motion.row).toBe(asset.clips.ArmedWalk.start + 15)
        expect(motion.incline).toBe(asset.clips.ArmedWalkUp.start + 15)
        expect(motion.blend).toBeCloseTo(0.5)
        s.weaponReady = 0
        s.heading = Math.PI
        s.gait += 4.96
        motion.sample(asset.clips, s, 22, (_, z) => z * slope)
        expect(motion.incline).toBe(asset.clips.WalkDown.start + 15)
        expect(motion.blend).toBe(1)
        // Changing stride length must not swap the planted foot.
        s.vy = 15
        motion.sample(asset.clips, s, 23, flat)
        const quarterRun = asset.clips.Run.start + asset.clips.Run.frames / 4
        expect(motion.row).toBe(quarterRun)
        s.gait += 7.8
        motion.sample(asset.clips, s, 24, flat)
        expect(motion.row).toBe(quarterRun)
        expect(motion.blend).toBe(0)
        motion.sample(asset.clips, s, 24, (_, z) => (z * slope) / 2)
        expect(motion.row).toBe(quarterRun)
        expect(motion.incline).toBe(asset.clips.RunDown.start + 7)
        expect(motion.blend).toBeCloseTo(0.5)
        expect(asset.poses.magFilter).toBe(THREE.LinearFilter)
        expect(asset.poses.minFilter).toBe(THREE.LinearFilter)
        asset.dispose()
    })
    it('keeps the guard stride continuous at fractional frames and across the loop at every distance', () => {
        const asset = model()
        const motion = new GuardMotion()
        for (const [name, stride, speed] of [
            ['Walk', 4.96, 6],
            ['Run', 7.8, 15],
        ] as const) {
            const { start, frames } = asset.clips[name]
            const s = soldier(1, { moving: true, vy: speed })
            for (let tick = 0; tick <= frames * 4; tick++) {
                s.gait = (stride * tick) / (frames * 4)
                for (const slope of [true, false]) {
                    motion.sample(asset.clips, s, s.gait / speed, flat, slope)
                    expect(motion.row).toBe(start + ((tick / 4) % frames))
                }
            }
        }
        asset.dispose()
    })
    it('carries the blade inside the sheath, then transfers it to the drawing hand', () => {
        const core = createGuardCore()
        const motion = new GuardMotion()
        const { data, width } = core.poses.image
        const hilt = new THREE.Vector3(0.3424, 1.16, 0.2438)
        const axis = new THREE.Vector3(0.19, 0.81, 0.55).normalize()
        const mouth = new THREE.Vector3(-0.2, 0.93, 0.09)
        const point = (row: number, bone: number, p: THREE.Vector3) => {
            const offset = row * width * 4 + bone * 12
            const m = Array.from(data!.subarray(offset, offset + 12), THREE.DataUtils.fromHalfFloat)
            return p.clone().applyMatrix4(new THREE.Matrix4().fromArray([...m, 0, 0, 0, 1]).transpose())
        }
        for (const name of ['Rest', 'Walk', 'Run'] as const) {
            const clip = core.clips[name]
            for (let i = 0; i <= clip.frames; i++) {
                const row = clip.start + i
                const guard = point(row, 20, hilt.clone().addScaledVector(axis, 0.08))
                expect(guard.distanceTo(point(row, 1, mouth))).toBeLessThan(0.003)
                expect(point(row, 20, hilt).distanceTo(point(row, 13, hilt))).toBeGreaterThan(0.35)
            }
        }
        const s = soldier(1, { state: 'fight', weaponReady: 0.5 })
        motion.sample(core.clips, s, 0.3, flat)
        expect(motion.row).toBe(core.clips.Draw.start + core.clips.Draw.frames / 2)
        for (const name of ['Draw', 'Block', 'Strike', 'CloseStrike', 'HitRight', 'Falls', 'ArmedWalk', 'ArmedRun'] as const) {
            const clip = core.clips[name]
            for (let i = name === 'Draw' ? 11 : 0; i <= clip.frames; i++) {
                const row = clip.start + i
                expect(point(row, 20, hilt).distanceTo(point(row, 13, hilt))).toBeLessThan(0.002)
            }
        }
        core.dispose()
    })
    it('keeps the sword grip, feet and contact tick in a crowded formation and distinguishes blocks from hits', () => {
        const asset = model()
        const { clips } = asset
        const motion = new GuardMotion()
        const s = soldier(1, { state: 'fight', swing: 0.45, crowding: 1 })
        motion.sample(clips, s, 1, flat, false, 0.9)
        expect(motion.row).toBe(clips.CloseStrike.start + 12)
        const data = Float32Array.from(asset.poses.image.data, THREE.DataUtils.fromHalfFloat)
        const matrix = (row: number, joint: number) => {
            const start = (row * 21 + joint) * 12
            return new THREE.Matrix4().fromArray([...data.slice(start, start + 12), 0, 0, 0, 1]).transpose()
        }
        const grip = new THREE.Vector3(0.3424, 1.16, 0.2438)
        const hand = matrix(motion.row, 13)
        expect(grip.clone().applyMatrix4(hand).z).toBeLessThan(
            grip.clone().applyMatrix4(matrix(clips.Strike.start + 12, 13)).z - 0.06,
        )
        expect(
            grip
                .clone()
                .applyMatrix4(hand)
                .distanceTo(grip.clone().applyMatrix4(matrix(motion.row, 12))),
        ).toBeLessThan(0.002)
        for (const joint of [10, 16, 19]) expect(matrix(motion.row, joint)).toEqual(matrix(clips.Strike.start + 12, joint))
        s.swing = 0
        for (let i = 0; i < 96; i++) {
            motion.sample(clips, s, i / 60, flat)
            expect(motion.row).toBeGreaterThanOrEqual(clips.Block.start + 5)
            expect(motion.row).toBeLessThanOrEqual(clips.Block.start + 9)
        }
        s.impact = { time: 1, side: 1, shield: true }
        motion.sample(clips, s, 1.12, flat)
        expect(motion.row).toBe(clips.Block.start + 20)
        s.swing = 0
        s.impact.shield = false
        motion.sample(clips, s, 1.13, flat)
        expect(motion.row).toBe(clips.HitRight.start + 8)
        s.impact.side = -1
        motion.sample(clips, s, 1.13, flat)
        expect(motion.row).toBe(clips.Hit.start + 8)
        asset.dispose()
    })
    it('uses the actual damage instant and holds the final fallen pose', () => {
        const asset = model(),
            motion = new GuardMotion(),
            s = soldier(1, { state: 'fight' })
        const { clips } = asset
        const sample = (t: number) => {
            motion.sample(clips, s, t, flat)
            return motion.row
        }
        expect(sample(1)).toBeGreaterThanOrEqual(clips.Block.start)
        s.hp--
        expect(sample(2)).toBe(clips.Hit.start)
        s.attackTimer = 0.1
        expect(sample(2.9)).toBe(clips.Strike.start + 6)
        s.swing = 0.45
        expect(sample(3)).toBe(clips.Strike.start + 12)
        s.state = 'dead'
        s.deathTime = 3
        expect(sample(3)).toBe(clips.Fall.start)
        expect(sample(7)).toBe(clips.Fall.start + clips.Fall.frames)
        asset.dispose()
    })
})

describe('army guard integration', () => {
    it('keeps the same pose through every transition including pending HD, low quality and shadowless overview', async () => {
        const load = vi.fn(async () => model())
        const { update, visible, view, r } = setup(load)
        const list = [soldier(15, { state: 'fight', swing: 0.45 })]
        const expectLod = (distance: number, name: string) => {
            update(list, distance)
            expect(visible().map((m) => m.geometry.name)).toEqual([name])
            const geo = visible()[0]!.geometry
            expect(geo.instanceCount).toBe(1)
            expect(geo.getAttribute('guardRoot').getW(0)).toBe(256)
            expect(geo.getAttribute('guardPose').getY(0)).toBe(packPose(troopSeed(15), 0))
            expect(geo.getAttribute('guardRoot').getY(0)).toBeCloseTo(0.025)
        }
        expectLod(1500, 'guard:far')
        expect(visible()[0]!.castShadow).toBe(false)
        expectLod(300, 'guard:line')
        update([soldier(2, { owner: 'cpu' }), soldier(3, { type: 'archer' }), soldier(4, { x: 400 })])
        view.guardDetail = false
        expectLod(30, 'guard:field')
        expect(load).not.toHaveBeenCalled()
        view.guardDetail = true
        expectLod(30, 'guard:field')
        await Promise.resolve()
        expectLod(30, 'guard')
        expectLod(30, 'guard')
        expect(r.stats.dirtyMatrixBytes + r.stats.dirtyPoseBytes).toBe(0)
        expectLod(41, 'guard')
        expectLod(54, 'guard:medium')
        expectLod(41, 'guard:medium')
        expectLod(80, 'guard:field')
        expectLod(130, 'guard:field')
        expectLod(160, 'guard:line')
        expectLod(130, 'guard:line')
        expectLod(420, 'guard:line')
        expectLod(500, 'guard:far')
        expectLod(420, 'guard:far')
        view.light.castShadow = false
        expectLod(30, 'guard')
        expect(visible()[0]!.castShadow).toBe(false)
        expect(load).toHaveBeenCalledTimes(1)
    })
    it('retains an edge fighter, respects fog, and restores draw ranges after shadows', async () => {
        const { update, visible, view, r } = setup()
        const s = soldier(1, { x: 20 })
        update([s])
        await Promise.resolve()
        for (const distance of [30, 53, 90, 220, 600]) {
            update([s], distance)
            const mesh = visible()[0]!
            const range = { ...mesh.geometry.drawRange }
            expect(mesh.castShadow).toBe(true)
            expect(mesh.customDepthMaterial).toBeInstanceOf(THREE.MeshDepthMaterial)
            Reflect.apply(mesh.onBeforeShadow, mesh, [])
            expect(mesh.geometry.drawRange.count).toBe((distance < 60 ? 163 : 128) * 3)
            Reflect.apply(mesh.onAfterShadow, mesh, [])
            expect(mesh.geometry.drawRange).toEqual(range)
        }
        r.update([s], [], [], flat, 2, 2, empty, empty, empty, view, { soldier: () => false, at: () => false })
        expect(visible()).toHaveLength(0)
        s.x = 0
        update([s])
        expect(r.stats.detailedGuards).toBe(1)
        view.guardDetail = false
        update([s])
        expect(visible().map((m) => m.geometry.name)).toEqual(['guard:field'])
    })
    it('preserves rings and banners, wading, corpse sink and immediate removal', async () => {
        const { update, visible, view, r } = setup()
        const s = soldier(1),
            ids = new Set([1])
        update([s])
        await Promise.resolve()
        update([s], 30, 2, ids)
        expect(visible()).toHaveLength(3)
        r.update([s], [], [], flat, 2, 2, empty, empty, empty, view, undefined, () => 1)
        const mesh = visible()[0]!
        expect(mesh.geometry.getAttribute('guardRoot').getY(0)).toBeLessThan(-2)
        s.state = 'dead'
        update([s], 30, 6, ids)
        expect(visible()).toEqual([mesh])
        expect(mesh.geometry.getAttribute('guardRoot').getW(0)).toBe(457)
        expect(mesh.geometry.getAttribute('guardRoot').getY(0)).toBeCloseTo(0.025 - 2.2)
        s.deathTime = -Infinity
        update([s])
        expect(visible()).toHaveLength(0)
    })
    it('keeps overflow soldiers on the new rig and grows streams without replaying old slots', async () => {
        const { update, visible, r } = setup()
        const list = Array.from({ length: 520 }, (_, i) => soldier(i, { y: -5 + i * 0.01 }))
        update(list)
        await Promise.resolve()
        update(list)
        expect(r.stats.guardLods).toEqual([
            GUARD_LOD.high,
            GUARD_LOD.close - GUARD_LOD.high,
            list.length - GUARD_LOD.close,
            0,
            0,
        ])
        const high = visible().find((m) => m.geometry.name === 'guard')!
        expect(high.geometry.getAttribute('guardRoot').getZ(0)).toBeCloseTo(list.at(-2)!.y)
        for (const distance of [30, 100, 320, 1500, 30]) {
            update(list, distance)
            expect(visible().every((m) => m.geometry.name.startsWith('guard'))).toBe(true)
            expect(visible().reduce((n, m) => n + m.geometry.instanceCount, 0)).toBe(list.length)
        }
        update(list.slice(0, 1), 2000)
        expect(visible()[0]!.geometry.instanceCount).toBe(1)
        expect(visible()[0]!.geometry.getAttribute('guardRoot').getZ(0)).toBe(-5)
    })
    it('keeps the built-in guard on a load failure and disposes a late response after scene destruction', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const failed = setup(async () => {
            throw Error('offline')
        })
        failed.update([soldier(1)])
        await Promise.resolve()
        await Promise.resolve()
        failed.update([soldier(1)])
        expect(warn).toHaveBeenCalledOnce()
        expect(failed.visible().map((m) => m.geometry.name)).toEqual(['guard:field'])
        const asset = model(),
            disposed = vi.spyOn(asset, 'dispose')
        const late = setup(async () => asset)
        late.update([soldier(2)])
        late.r.destroy()
        renderers.pop()
        await Promise.resolve()
        expect(disposed).toHaveBeenCalledOnce()
        expect(late.r.group.children).toHaveLength(0)
    })
})
