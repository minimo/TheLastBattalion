import { afterEach, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { createTerrainWarmup } from './terrainWarmup'

afterEach(() => vi.unstubAllGlobals())

it('同じ材質の木でも変形の有無で影と本体を別々に準備し、地形の交換時に解放する', () => {
    const queue = new Map<number, IdleRequestCallback>()
    let next = 0
    vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
        queue.set(++next, callback)
        return next
    })
    vi.stubGlobal('cancelIdleCallback', (id: number) => queue.delete(id))
    const released = vi.fn()
    const leaf = new THREE.MeshStandardMaterial({ alphaToCoverage: true, side: THREE.DoubleSide })
    const compile = vi.fn((mesh: THREE.Mesh) => {
        if (mesh.material === leaf) return
        const depth = mesh.material as THREE.MeshDepthMaterial
        expect(depth).toMatchObject({ side: THREE.DoubleSide, alphaTest: 0.5 })
        depth.addEventListener('dispose', released)
    })
    const scene = new THREE.Scene()
    const fog = new THREE.Fog(0, 0, 10)
    scene.fog = fog
    const renderer = { compile, getRenderTarget: () => null, setRenderTarget: vi.fn() }
    const sun = new THREE.DirectionalLight()
    sun.shadow.map = new THREE.WebGLRenderTarget(4, 4)
    const warmup = createTerrainWarmup(renderer as unknown as THREE.WebGLRenderer, new THREE.Camera(), scene, sun)
    const group = new THREE.Group()
    const trees = [true, false, true].map(morph => {
        const geometry = new THREE.BufferGeometry()
        if (morph) geometry.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 0, 0], 3)]
        const mesh = new THREE.InstancedMesh(geometry, leaf, 1)
        mesh.castShadow = true
        return mesh
    })
    group.add(...trees)
    warmup.start([group], new THREE.Group())
    for (let i = 0; i < 5 && queue.size; i++) {
        const count = compile.mock.calls.length
        const [id, work] = queue.entries().next().value!
        queue.delete(id)
        work({ didTimeout: true, timeRemaining: () => 0 })
        expect(compile.mock.calls.length - count).toBeLessThanOrEqual(2)
        expect(scene.fog).toBe(fog)
        expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(null)
        for (const mesh of trees) expect(mesh.material).toBe(leaf)
    }
    expect(compile).toHaveBeenCalledTimes(4)
    warmup.start([group], new THREE.Group())
    expect(released).toHaveBeenCalledTimes(2)
    warmup.clear()
    expect(queue.size).toBe(0)
    sun.shadow.dispose()
})
