import * as THREE from 'three'
import { createResources, type Resources } from './resources'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { createSurfaceMaterials } from './materials'
import { LOD, detailLevel } from '../performance/lod'

/** 人間軍は青、魔王軍は赤。 */
export const FACTION = { player: 0x6f9be8, cpu: 0xe0614f, neutral: 0xf1e4be }
/** 隠れ判定（ラベルが建物の後ろにあるか）専用の形を置くレイヤー。カメラはこのレイヤーを描かない。 */
export const OCCLUDER_LAYER = 1
/** これより小さい部材（窓・胸壁・杭など）は隠れ判定に使わない。 */
const OCCLUDER_MIN_VOLUME = 100

/** 色の違いと部材の下端の陰を頂点に焼く。材質ごとに1回の描画で済む。 */
function tintBuildingPart(geometry: THREE.BufferGeometry, color: THREE.Color) {
    const p = geometry.getAttribute('position')
    const tint = new THREE.Uint16BufferAttribute(new Uint16Array(p.count * 3), 3, true)
    const { min, max } = geometry.boundingBox!
    const height = max.y - min.y
    const shade = .25 * Math.min(1, height / 6)
    for (let i = 0; i < p.count; i++) {
        const light = 1 - shade * (max.y - p.getY(i)) / Math.max(.01, height)
        tint.setXYZ(i, color.r * light, color.g * light, color.b * light)
    }
    geometry.setAttribute('color', tint)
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
        const batches = new Map<THREE.Material, { main: THREE.BufferGeometry[]; fine: THREE.BufferGeometry[] }>()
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
            const g = child.geometry.clone().applyMatrix4(child.matrix)
            // 箱や円柱の共有頂点を展開しない。押し出し形状などにだけ連番を付ける。
            if (!g.index) g.setIndex(Array.from({ length: g.getAttribute('position').count }, (_, i) => i))
            // Merging requires identical attribute sets.
            for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name)
            const mat = building && child.material instanceof THREE.MeshStandardMaterial
                ? surfaces.buildingMaterial(child.material) : child.material
            if (mat !== child.material) tintBuildingPart(g, child.material.color)
            if (!batches.has(mat)) batches.set(mat, { main: [], fine: [] })
            // 旗竿・屋根の支柱と、丸太の上蓋を兼ねる尖端（ConeGeometry）は遠景でも残す。
            const thin = Number(size.x < 1) + Number(size.y < 1) + Number(size.z < 1) >= 2
            const support = child.geometry instanceof THREE.CylinderGeometry
                && (!(child.geometry instanceof THREE.ConeGeometry) || child.geometry.parameters.openEnded)
            const fine = building && !support && (thin || Math.max(size.x, size.y, size.z) < 2.1)
            batches.get(mat)![fine ? 'fine' : 'main'].push(g)
            group.remove(child)
        }
        batches.forEach(({ main, fine }, mat) => {
            const parts = main.concat(fine)
            const geometry = owner.own(mergeGeometries(parts)!)
            const mesh = part(group, geometry, mat, 0, 0, 0, 1, 1, 1)
            if (fine.length) ranges.push({ mesh, count: main.reduce((sum, g) => sum + g.index!.count, 0) })
            parts.forEach(g => g.dispose())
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
