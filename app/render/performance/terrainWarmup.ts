import * as THREE from 'three'

// Each forest chunk shares geometry and materials with the others. Its
// inactive levels are detached from the scene, so keep one set per species.
export function createTerrainWarmup(
    renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene, sun: THREE.DirectionalLight,
) {
    let idle: number | undefined
    const depths: THREE.MeshDepthMaterial[] = []
    function clear() {
        if (idle !== undefined) cancelIdleCallback(idle)
        idle = undefined
        for (const depth of depths) depth.dispose()
        depths.length = 0
    }

    // A depth pass targets a linear texture and has no fog. Compiling it
    // against the canvas would cache an unused display-colour variant.
    function shadow(mesh: THREE.Mesh, depth: THREE.Material) {
        const map = sun.shadow.map
        if (!(map instanceof THREE.WebGLRenderTarget)) return
        const target = renderer.getRenderTarget()
        const fog = scene.fog
        const original = mesh.material
        try {
            renderer.setRenderTarget(map)
            scene.fog = null
            mesh.material = depth
            renderer.compile(mesh, sun.shadow.camera, scene)
        } finally {
            mesh.material = original
            scene.fog = fog
            renderer.setRenderTarget(target)
        }
    }

    function start(samples: THREE.Group[], army: THREE.Group) {
        clear()
        if (typeof requestIdleCallback !== 'function') return
        const stack: THREE.Object3D[] = [...samples, army]
        const seen = new Set<string>()
        function work() {
            idle = undefined
            while (stack.length) {
                const obj = stack.pop()!
                for (const child of obj.children) stack.push(child)
                if (!(obj instanceof THREE.Mesh)) continue
                // The army creates its first batches during the first frame.
                // Use the existing animated depth material for each skeleton.
                if (obj.customDepthMaterial) {
                    const key = obj.customDepthMaterial.uuid
                    if (seen.has(key)) continue
                    seen.add(key)
                    shadow(obj, obj.customDepthMaterial)
                    break
                }
                if (!(obj instanceof THREE.InstancedMesh)) continue
                const material = obj.material
                if (!(material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshLambertMaterial)) continue
                const morph = obj.geometry.morphAttributes
                const key = [material.uuid, !!obj.instanceColor, !!morph.position, !!morph.normal, obj.castShadow].join('/')
                if (seen.has(key)) continue
                seen.add(key)
                renderer.compile(obj, camera, scene)
                if (obj.castShadow) {
                    const depth = new THREE.MeshDepthMaterial({
                        map: material.map,
                        alphaTest: material.alphaToCoverage ? 0.5 : material.alphaTest,
                        side: material.shadowSide ?? (material.side === THREE.DoubleSide ? THREE.DoubleSide :
                            material.side === THREE.FrontSide ? THREE.BackSide : THREE.FrontSide),
                    })
                    depths.push(depth)
                    shadow(obj, depth)
                }
                break
            }
            if (stack.length) schedule()
        }
        function schedule() {
            // Even when a busy battlefield has no spare frames, issue at most
            // one geometry variant at a time without waiting on GPU completion.
            idle = requestIdleCallback(work, { timeout: 180 })
        }
        schedule()
    }
    return { start, clear }
}
