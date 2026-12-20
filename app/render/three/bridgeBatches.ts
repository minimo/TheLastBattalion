import * as THREE from 'three'
import { detailLevel, LOD } from '../performance/lod'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { ModelKit } from './models'

/** 地図に最初からある橋。建設中の橋は別の描画系で扱う。 */
export function createBridgeBatches(kit: ModelKit) {
    const group = new THREE.Group()
    group.name = 'bridges'
    const rounded = new RoundedBoxGeometry(1, 1, 1, 1, .09)
    const nail = new THREE.CylinderGeometry(1, 1, 1, 6)
    const batches = new Map<string, { wood: boolean; material: THREE.Material; matrices: THREE.Matrix4[] }>()
    const meshes: THREE.InstancedMesh[] = []
    const boards: THREE.InstancedMesh[] = []
    return {
        group,
        add(tile: THREE.Group) {
            tile.updateMatrixWorld()
            const cell = Math.floor(tile.position.x / 256) + ',' + Math.floor(tile.position.z / 256)
            for (const part of tile.children) {
                if (!(part instanceof THREE.Mesh)) continue
                const wood = part.geometry === kit.rounded
                const key = cell + ':' + part.material.id + ':' + wood
                let batch = batches.get(key)
                if (!batch) {
                    batch = { wood, material: part.material, matrices: [] }
                    batches.set(key, batch)
                }
                batch.matrices.push(part.matrixWorld)
            }
        },
        finish() {
            for (const { wood, material, matrices } of batches.values()) {
                const mesh = new THREE.InstancedMesh(wood ? rounded : nail, material, matrices.length)
                matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix))
                mesh.castShadow = wood
                mesh.receiveShadow = true
                mesh.computeBoundingBox()
                mesh.boundingSphere = mesh.boundingBox!.getBoundingSphere(new THREE.Sphere())
                mesh.matrixAutoUpdate = false
                meshes.push(mesh)
                if (wood) boards.push(mesh)
                group.add(mesh)
            }
            batches.clear()
        },
        update(camera: THREE.Vector3, scale = 1) {
            // 床・欄干・坂の配置は同じ。遠景では角の丸みだけを省く。
            for (const mesh of boards) {
                const near = detailLevel(LOD.bridge, mesh.boundingBox!.distanceToPoint(camera), mesh.geometry === rounded ? 0 : 1, scale) === 0
                mesh.geometry = near ? rounded : kit.box
            }
        },
        destroy() {
            meshes.forEach(mesh => mesh.dispose())
            rounded.dispose(); nail.dispose()
        },
    }
}
