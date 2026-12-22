import * as THREE from 'three'
import { detailLevel, LOD } from '../performance/lod'

/** 影用に並べ替えた後も、同じ枝の葉を番号で引けるようにする。 */
export type Crown = {
    geometry: THREE.BufferGeometry
    shadows: number
    shadowCount: number
    plates: Map<number, { first: number; count: number; index: number; size: number }>
}

/** 遠くでも影を落とす房を優先し、手前では消える房の影だけを追加する。 */
function alignShadows(crowns: Crown[]) {
    const ids = new Set<number>()
    for (let i = crowns.length - 1; i >= 0; i--) {
        const crown = crowns[i]!, coarse = crowns[i + 1]
        const extra = [...crown.plates.keys()].filter(id => !coarse?.plates.has(id))
        const add = Math.min(extra.length, crown.shadows - ids.size)
        for (let j = 0; j < add; j++) ids.add(extra[Math.floor((j + .5) * extra.length / add)]!)
        const index = crown.geometry.index!
        const original = index.array.slice()
        let offset = 0
        for (const shadow of [true, false]) {
            for (const [id, part] of crown.plates) {
                if (ids.has(id) !== shadow) continue
                index.array.set(original.subarray(part.index, part.index + part.size), offset)
                offset += part.size
            }
            if (shadow) crown.shadowCount = offset
        }
    }
}

const flat = [[0, 0], [1, 1], [2, 2], [3, 3]] as const
const foldedPine = [[0, 0], [0, 1], [1, 1], [2, 2], [2, 3], [3, 3]] as const
const foldedBroadleaf = [[0, 0], [1, 1], [0, 2], [1, 3], [2, 2], [3, 3]] as const

/**
 * 次の段階でも残る房は同じ枝の四隅へ、消える房はその場で一点へ寄せる。
 * 近景で折った房の中間点も、遠景の辺の中点へ戻す。針葉は横に3列、広葉は縦に3行。
 */
export function connectCrowns(crowns: Crown[], foldedAcross = false) {
    alignShadows(crowns)
    for (let level = 0; level < crowns.length - 1; level++) {
        const fine = crowns[level]!, coarse = crowns[level + 1]!
        const position = fine.geometry.getAttribute('position').clone()
        const normal = fine.geometry.getAttribute('normal').clone()
        const nextPosition = coarse.geometry.getAttribute('position')
        const nextNormal = coarse.geometry.getAttribute('normal')
        const a = new THREE.Vector3(), b = new THREE.Vector3()
        for (const [id, { first, count }] of fine.plates) {
            const next = coarse.plates.get(id)
            if (!next) {
                a.fromBufferAttribute(position, first).lerp(b.fromBufferAttribute(position, first + count - 1), .5)
                for (let i = first; i < first + count; i++) position.setXYZ(i, a.x, a.y, a.z)
                continue
            }
            const corners = count === 4 ? flat : foldedAcross ? foldedPine : foldedBroadleaf
            for (const [j, [left, right]] of corners.entries()) {
                const from = next.first + left, to = next.first + right
                a.fromBufferAttribute(nextPosition, from).lerp(b.fromBufferAttribute(nextPosition, to), .5)
                position.setXYZ(first + j, a.x, a.y, a.z)
                a.fromBufferAttribute(nextNormal, from).lerp(b.fromBufferAttribute(nextNormal, to), .5).normalize()
                normal.setXYZ(first + j, a.x, a.y, a.z)
            }
        }
        fine.geometry.morphAttributes.position = [position]
        fine.geometry.morphAttributes.normal = [normal]
    }
}

/**
 * 円柱の周を次の段階の角に合わせ、根張りは幹の裾に収める。
 * 幹の後ろは同じ順の太枝、小枝（各2輪の三角柱）。省く枝だけ付け根へ縮める。
 */
export function connectTrunks(fine: THREE.BufferGeometry, coarse: THREE.BufferGeometry,
    sides: number, nextSides: number, rooted: boolean) {
    const position = fine.getAttribute('position').clone(), next = coarse.getAttribute('position')
    const trunkEnd = (sides + 1) * (rooted ? 3 : 2)
    for (let i = 0; i < trunkEnd; i++) {
        const column = Math.round((i % (sides + 1)) * nextSides / sides)
        const to = column + (i > sides ? nextSides + 1 : 0)
        position.setXYZ(i, next.getX(to), next.getY(to), next.getZ(to))
    }
    const retained = next.count - (nextSides + 1) * 2
    for (let i = trunkEnd + retained; i < position.count; i += 8) {
        const root = new THREE.Vector3().fromBufferAttribute(position, i + 4)
        for (let j = 0; j < 8; j++) position.setXYZ(i + j, root.x, root.y, root.z)
    }
    fine.morphAttributes.position = [position]
}

type Chunk = { box: THREE.Box3; views: THREE.Group[]; level: number }

export function treeDetailUpdater(group: THREE.Group, chunks: Chunk[], policy: typeof LOD.woodland | typeof LOD.broadleaf) {
    // 全段階の形状は区画間で共有し、変形率だけを区画ごとに更新する。
    const weight = new THREE.Mesh()
    weight.morphTargetInfluences = [0]
    const transitions = chunks.map(chunk => chunk.views.map(view => {
        const meshes = view.children.filter((m): m is THREE.InstancedMesh =>
            m instanceof THREE.InstancedMesh && !!m.geometry.morphAttributes.position)
        let previous = -1
        const set = (value: number) => {
            if (value === previous) return
            previous = value
            weight.morphTargetInfluences![0] = value
            for (const mesh of meshes) {
                for (let i = 0; i < mesh.count; i++) mesh.setMorphAt(i, weight)
                mesh.morphTexture!.needsUpdate = true
            }
        }
        set(0)
        return set
    }))
    // ズームイン側の境界までに変形を終え、往復しても同じ形で切り替える。
    return (camera: THREE.Vector3, scale: number) => {
        for (const [index, chunk] of chunks.entries()) {
            const distance = chunk.box.distanceToPoint(camera)
            const level = detailLevel(policy, distance, chunk.level, scale)
            const end = policy.distances[level]
            if (end !== undefined) {
                const finish = end - policy.margin
                const start = finish - Math.min(finish * .5, 220)
                transitions[index]![level]!(THREE.MathUtils.smoothstep(distance / scale, start, finish))
            }
            if (level === chunk.level) continue
            group.remove(chunk.views[chunk.level]!)
            group.add(chunk.views[level]!)
            chunk.level = level
        }
    }
}
