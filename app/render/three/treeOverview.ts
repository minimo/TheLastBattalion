import * as THREE from 'three'

type Chunk = { views: THREE.Group[]; level: number; box: THREE.Box3 }

function makeBatch(source: THREE.InstancedMesh, capacity: number, shared?: THREE.InstancedBufferAttribute) {
    // The entire active prefix is copied before drawing. Avoid building unused identity matrices.
    const mesh = new THREE.InstancedMesh(source.geometry, source.material, 0)
    mesh.instanceMatrix = shared ?? new THREE.InstancedBufferAttribute(new Float32Array(capacity * 16), 16)
    mesh.boundingSphere = new THREE.Sphere()
    mesh.matrixAutoUpdate = false
    mesh.frustumCulled = false
    mesh.receiveShadow = source.receiveShadow
    if (source.instanceColor) mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    let casters = 0
    let visible = 0
    mesh.onBeforeShadow = (...args) => {
        mesh.count = casters
        source.onBeforeShadow(...args)
    }
    mesh.onAfterShadow = (...args) => {
        source.onAfterShadow(...args)
        mesh.count = visible
    }
    return {
        mesh,
        finish(count: number, shadowCount: number, bounds: THREE.Box3) {
            bounds.getBoundingSphere(mesh.boundingSphere!)
            visible = mesh.count = count
            casters = shadowCount
            mesh.castShadow = source.castShadow && casters > 0
            mesh.visible = count > 0
            for (const attr of [shared ? null : mesh.instanceMatrix, mesh.instanceColor]) {
                if (!attr || !count) continue
                attr.clearUpdateRanges()
                attr.addUpdateRange(0, count * attr.itemSize)
                attr.needsUpdate = true
            }
        },
    }
}

/** Only the last LOD has two rigid parts per tree and no morph state.
 * Keep the original chunks for camera motion, edits and shadow-only trees. */
export function createTreeOverview(group: THREE.Group, chunks: Chunk[]) {
    const view = new THREE.Frustum(),
        projection = new THREE.Matrix4()
    const merged: THREE.Group[] = []
    const matrix = new THREE.Matrix4(),
        sphere = new THREE.Sphere()
    let batches: ReturnType<typeof makeBatch>[] = []
    const clear = () => {
        for (const original of merged) original.visible = true
        merged.length = 0
        for (const { mesh } of batches) mesh.visible = false
    }
    const dispose = () => {
        clear()
        for (const { mesh } of batches) {
            mesh.removeFromParent()
            mesh.dispose()
        }
        batches = []
    }
    function append(original: THREE.Group, first: number, clip: boolean) {
        const parts = original.children as [THREE.InstancedMesh, THREE.InstancedMesh]
        const count = parts[0].count
        if (!clip) {
            for (let part = 0; part < 2; part++) {
                const dest = batches[part]!.mesh,
                    src = parts[part]!
                if (part === 0 || src.instanceMatrix !== parts[0].instanceMatrix)
                    dest.instanceMatrix.array.set(src.instanceMatrix.array, first * 16)
                if (src.instanceColor) dest.instanceColor!.array.set(src.instanceColor.array, first * 3)
            }
            return first + count
        }
        // Test the two bounding spheres only at the edge of the picture.
        // These chunks are outside the shadow camera, so no receiver loses a caster.
        for (const part of parts) if (!part.geometry.boundingSphere) part.geometry.computeBoundingSphere()
        for (let i = 0; i < count; i++) {
            let inside = false
            for (const part of parts) {
                part.getMatrixAt(i, matrix)
                if (view.intersectsSphere(sphere.copy(part.geometry.boundingSphere!).applyMatrix4(matrix))) {
                    inside = true
                    break
                }
            }
            if (!inside) continue
            for (let part = 0; part < 2; part++) {
                const dest = batches[part]!.mesh,
                    src = parts[part]!
                if (part === 0 || src.instanceMatrix !== parts[0].instanceMatrix) {
                    src.getMatrixAt(i, matrix)
                    dest.setMatrixAt(first, matrix)
                }
                const c = src.instanceColor
                if (c) dest.instanceColor!.setXYZ(first, c.getX(i), c.getY(i), c.getZ(i))
            }
            first++
        }
        return first
    }
    const point = new THREE.Vector3()
    function edge(box: THREE.Box3) {
        for (const plane of view.planes) {
            const n = plane.normal
            point.set(n.x > 0 ? box.min.x : box.max.x, n.y > 0 ? box.min.y : box.max.y, n.z > 0 ? box.min.z : box.max.z)
            if (plane.distanceToPoint(point) < 0) return true
        }
        return false
    }
    function pack(camera: THREE.Camera, light: THREE.Frustum) {
        clear()
        view.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
        const lit: Chunk[] = [],
            rest: Chunk[] = []
        let total = 0
        for (const chunk of chunks) {
            if (chunk.level !== chunk.views.length - 1) continue
            const original = chunk.views[chunk.level]!
            const trunk = original.children[0] as THREE.InstancedMesh
            if (!original.visible || !view.intersectsSphere(trunk.boundingSphere!)) continue
            total += trunk.count
            if (light.intersectsSphere(trunk.boundingSphere!)) lit.push(chunk)
            else rest.push(chunk)
        }
        if (lit.length + rest.length < 64) return
        if (!batches.length || batches[0]!.mesh.instanceMatrix.count < total) {
            dispose()
            const capacity = Math.ceil(total / 4096) * 4096
            const source = (lit[0] ?? rest[0])!.views.at(-1)!
            const [trunk, crown] = source.children as [THREE.InstancedMesh, THREE.InstancedMesh]
            const wood = makeBatch(trunk, capacity)
            // Conifers and woodland crowns share the trunk transform. Broadleaf crowns have their own.
            const shared = trunk.instanceMatrix === crown.instanceMatrix ? wood.mesh.instanceMatrix : undefined
            batches = [wood, makeBatch(crown, capacity, shared)]
            for (const { mesh } of batches) group.add(mesh)
        }
        const bounds = new THREE.Box3()
        let count = 0
        const add = (chunk: Chunk, clip: boolean) => {
            const original = chunk.views[chunk.level]!
            bounds.union(chunk.box)
            count = append(original, count, clip)
            original.visible = false
            merged.push(original)
        }
        for (const chunk of lit) add(chunk, false)
        const casters = count
        for (const chunk of rest) add(chunk, edge(chunk.box))
        for (const batch of batches) batch.finish(count, casters, bounds)
    }
    return { pack, clear, dispose }
}
