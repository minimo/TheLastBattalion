import * as THREE from 'three'
import { createResources, type Resources } from './resources'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { createSurfaceMaterials } from './materials'
import { LOD, detailLevel } from '../performance/lod'

/** 人間軍は青、魔王軍は赤。 */
export const FACTION = { player: 0x6f9be8, cpu: 0xe0614f, neutral: 0xf1e4be }
/** 隠れ判定（ラベルが建物の後ろにあるか）専用の形を置くレイヤー。カメラはこのレイヤーを描かない。 */
export const OCCLUDER_LAYER = 1
/** これより小さい部材（窓・胸壁・杭など）は隠れ判定に使わない。 */
const OCCLUDER_MIN_VOLUME = 100

const indexCount = (geometry: THREE.BufferGeometry): number =>
    geometry.index?.count ?? geometry.getAttribute('position').count

/** 箱・円柱・押し出し形状の頂点を、部材ごとに複製せず描画用の配列へ直接変換する。 */
function mergeParts(parts: THREE.Mesh[], tinted: boolean) {
    let vertices = 0, indices = 0
    for (const { geometry } of parts) {
        vertices += geometry.getAttribute('position').count
        indices += indexCount(geometry)
    }
    const positions = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3)
    const normals = new THREE.BufferAttribute(new Float32Array(vertices * 3), 3)
    const uvs = new THREE.BufferAttribute(new Float32Array(vertices * 2), 2)
    const colors = tinted ? new THREE.BufferAttribute(new Uint16Array(vertices * 3), 3, true) : undefined
    const index = vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices)
    const v = new THREE.Vector3(), normalMatrix = new THREE.Matrix3()
    let start = 0, cursor = 0
    for (const { geometry, material, matrix } of parts) {
        const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv')
        normalMatrix.getNormalMatrix(matrix)
        let bottom = Infinity, top = -Infinity
        for (let i = 0; i < p.count; i++) {
            const j = start + i
            v.fromBufferAttribute(p, i).applyMatrix4(matrix)
            positions.setXYZ(j, v.x, v.y, v.z)
            const y = positions.getY(j)
            bottom = Math.min(bottom, y)
            top = Math.max(top, y)
            v.fromBufferAttribute(n, i).applyNormalMatrix(normalMatrix)
            normals.setXYZ(j, v.x, v.y, v.z)
            uvs.setXY(j, uv.getX(i), uv.getY(i))
        }
        // 部材ごとの下端の陰は、回転・拡縮後の高さで焼き込む。
        if (colors && material instanceof THREE.MeshStandardMaterial) {
            const height = top - bottom, shade = .25 * Math.min(1, height / 6)
            const color = material.color
            for (let j = start; j < start + p.count; j++) {
                const light = 1 - shade * (top - positions.getY(j)) / Math.max(.01, height)
                colors.setXYZ(j, color.r * light, color.g * light, color.b * light)
            }
        }
        // 箱や円柱の共有頂点はそのままに、押し出し形状などにだけ連番を付ける。
        const src = geometry.index
        if (src) {
            for (let i = 0; i < src.count; i++) index[cursor++] = start + src.getX(i)
        } else {
            for (let i = 0; i < p.count; i++) index[cursor++] = start + i
        }
        start += p.count
    }
    const result = new THREE.BufferGeometry()
    result.setAttribute('position', positions)
    result.setAttribute('normal', normals)
    result.setAttribute('uv', uvs)
    if (colors) result.setAttribute('color', colors)
    result.setIndex(new THREE.BufferAttribute(index, 1))
    return result
}

export function createModelKit() {
    const shared = createResources()
    const box = shared.own(new THREE.BoxGeometry(1, 1, 1))
    const rounded = shared.own(new RoundedBoxGeometry(1, 1, 1, 3, .09))
    const cylinder = shared.own(new THREE.CylinderGeometry(1, 1, 1, 24))
    const lowCylinder = shared.own(new THREE.CylinderGeometry(1, 1, 1, 8))
    const cone = shared.own(new THREE.ConeGeometry(1, 1, 32))
    const sphere = shared.own(new THREE.SphereGeometry(1, 20, 14))
    const surfaces = createSurfaceMaterials()
    const { material, metal, cloth } = surfaces
    const part = (parent: THREE.Object3D, geometry: THREE.BufferGeometry, color: number | THREE.Material, x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
        const mesh = new THREE.Mesh(geometry, typeof color === 'number' ? material(color) : color)
        mesh.position.set(x, y, z); mesh.scale.set(sx, sy, sz)
        mesh.castShadow = mesh.receiveShadow = true
        parent.add(mesh)
        return mesh
    }
    const occluderMaterial = shared.own(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }))
    // Merge static detail by material; hundreds of stakes remain only a few draw calls.
    // 結合したメッシュは城全体ほどの大きさになり、レイキャストが全三角形の総当たりになる。
    // そこで大きな部材だけを、描画されない隠れ判定用の形（OCCLUDER_LAYER）として個別に残す。
    const bake = (group: THREE.Group, owner: Resources, building = false) => {
        const batches = new Map<THREE.Material, { main: THREE.Mesh[]; fine: THREE.Mesh[]; tinted: boolean }>()
        const ranges: { mesh: THREE.Mesh; count: number }[] = []
        const occluders: THREE.Mesh[] = []
        const size = new THREE.Vector3()
        for (const child of [...group.children]) {
            if (!(child instanceof THREE.Mesh) || Array.isArray(child.material)) continue
            child.updateMatrix()
            if (!child.geometry.boundingBox) child.geometry.computeBoundingBox()
            child.geometry.boundingBox!.getSize(size).multiply(child.scale)
            if (!child.material.transparent && Math.abs(size.x * size.y * size.z) >= OCCLUDER_MIN_VOLUME) {
                // 部材の形をそのまま使う（描画しないので、元の形を dispose してもGPUの資源は関係ない）。
                const occluder = new THREE.Mesh(child.geometry, occluderMaterial)
                occluder.matrix.copy(child.matrix)
                occluder.matrixAutoUpdate = false
                occluder.layers.set(OCCLUDER_LAYER)
                occluders.push(occluder)
            }
            const mat = building && child.material instanceof THREE.MeshStandardMaterial
                ? surfaces.buildingMaterial(child.material) : child.material
            if (!batches.has(mat)) batches.set(mat, { main: [], fine: [], tinted: mat !== child.material })
            // 旗竿・屋根の支柱と、丸太の上蓋を兼ねる尖端（ConeGeometry）は遠景でも残す。
            const thin = Number(size.x < 1) + Number(size.y < 1) + Number(size.z < 1) >= 2
            const support = child.geometry instanceof THREE.CylinderGeometry
                && (!(child.geometry instanceof THREE.ConeGeometry) || child.geometry.parameters.openEnded)
            const fine = building && !support && (thin || Math.max(size.x, size.y, size.z) < 2.1)
            batches.get(mat)![fine ? 'fine' : 'main'].push(child)
            group.remove(child)
        }
        batches.forEach(({ main, fine, tinted }, mat) => {
            const geometry = owner.own(mergeParts(main.concat(fine), tinted))
            const mesh = part(group, geometry, mat, 0, 0, 0, 1, 1, 1)
            if (fine.length) ranges.push({ mesh, count: main.reduce((sum, { geometry }) => sum + indexCount(geometry), 0) })
        })
        if (occluders.length) group.add(...occluders)
        return ranges
    }
    const bakeBuilding = (statics: THREE.Group, owner: Resources, root: THREE.Group) => {
        const ranges = bake(statics, owner, true)
        const bounds = new THREE.Box3()
        for (const mesh of statics.children) if (mesh instanceof THREE.Mesh && mesh.layers.isEnabled(0)) {
            mesh.geometry.computeBoundingBox()
            bounds.union(mesh.geometry.boundingBox!)
        }
        // 本陣は移動しない。ワールド座標の外接箱から距離を取り、城の拡大率にも対応する。
        root.updateMatrix()
        bounds.applyMatrix4(root.matrix)
        let level = 0
        return (camera: THREE.Vector3, scale: number) => {
            const next = detailLevel(LOD.building, bounds.distanceToPoint(camera), level, scale)
            if (level === next) return
            level = next
            for (const { mesh, count } of ranges) {
                mesh.visible = level === 0 || count > 0
                mesh.geometry.setDrawRange(0, level === 0 ? Infinity : count)
            }
        }
    }
    const curveCloth = (width: number, height: number) => {
        const geometry = new THREE.PlaneGeometry(width, height, 12, 12)
        const position = geometry.getAttribute('position')
        for (let i = 0; i < position.count; i++) {
            const x = position.getX(i), y = position.getY(i)
            position.setZ(i, Math.sin(x * 2.4) * .18 + Math.sin(y * .9 + x) * .18)
        }
        geometry.computeVertexNormals()
        return geometry
    }
    return { box, rounded, cone, cylinder, lowCylinder, sphere, surfaces, material, metal, cloth, part, bake, bakeBuilding, curveCloth, destroy() {
        shared.dispose()
        surfaces.destroy()
    } }
}
export type ModelKit = ReturnType<typeof createModelKit>
