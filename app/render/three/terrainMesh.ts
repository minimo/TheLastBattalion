import * as THREE from 'three'
import { detailLevel, LOD } from '../performance/lod'
import { MAP_MIN, MAP_MAX, MESH_STEP, type Heightfield } from './heightfield'
import { createLandscape, LANDSCAPE_RADIUS, TERRAIN_CENTER, smooth } from './landscape'
import type { MapTheme } from './mapTheme'

/**
 * 地面の区画の一辺（網目の数）。
 * 網目は細かく（MESH_STEP）、戦場を見渡すと1つが画面の1画素より小さくなって描画が重いので、遠い区画は網目を1つおきに間引く。
 */
const TERRAIN_CHUNK = 64

/**
 * 区画の外周は粗い網でも全頂点を通る。辺の中点を間引いた三角形だけを分割し、
 * 隣の区画の詳細度にかかわらず継ぎ目を閉じる。各間隔は1または2。
 */
export function terrainIndices(xs: number[], ys: number[], size: number) {
    const indices: number[] = []
    const triangle = (a: number, b: number, c: number, splitAB: boolean, splitAC: boolean) => {
        if (splitAB) {
            const mid = (a + b) / 2
            indices.push(mid, b, c)
            b = mid
        }
        if (splitAC) {
            const mid = (a + c) / 2
            indices.push(mid, b, c)
            c = mid
        }
        indices.push(a, b, c)
    }
    for (let j = 1; j < ys.length; j++) for (let i = 1; i < xs.length; i++) {
        const x = xs[i - 1]!, y = ys[j - 1]!, dx = xs[i]! - x, dy = ys[j]! - y
        const p = y * size + x, q = p + dx, r = p + size * dy, t = r + dx
        if (dx === 1 && dy === 1) indices.push(p, r, q, t, q, r)
        else {
            triangle(p, r, q, dy === 2 && i === 1, dx === 2 && j === 1)
            triangle(t, q, r, dy === 2 && i === xs.length - 1, dx === 2 && j === ys.length - 1)
        }
    }
    return indices
}

/** Shared world coordinates and normals prevent a visible join around the battlefield. */
export function createTerrainMeshes(field: Heightfield, landscape: ReturnType<typeof createLandscape>, material: THREE.Material, ground: MapTheme['ground'], trail?: (x: number) => number) {
    const grassland = ['standard', 'greatRiver', 'meadow', 'forest', 'marsh'].includes(field.mapType)
    const make = () => ({ positions: [] as number[], normals: [] as number[], colors: [] as number[], indices: [] as number[] })
    type Buffers = ReturnType<typeof make>
    const green = new THREE.Color(ground.base), dry = new THREE.Color(ground.patch), rock = new THREE.Color(ground.rock), sand = new THREE.Color(ground.shore)
    const crest = ground.crest && { ...ground.crest, color: new THREE.Color(ground.crest.color) }
    const color = new THREE.Color(), normal = new THREE.Vector3()
    const vertex = (buffers: Buffers, x: number, y: number) => {
        const h = landscape.heightAt(x, y)
        const east = landscape.heightAt(x + 2, y), west = landscape.heightAt(x - 2, y)
        const north = landscape.heightAt(x, y - 2), south = landscape.heightAt(x, y + 2)
        normal.set(west - east, 4, north - south).normalize()
        const slope = 1 - normal.y
        // 法線用の標高を再利用し、谷筋を暗く、稜線を少し明るくする。
        const hollow = Math.max(-.5, Math.min(1, east + west + north + south - 4 * h))
        const patch = landscape.noise(x * .022, y * .022)
        const meadow = smooth(-.76, .76, landscape.noise(x * .004 + patch * .14, y * .004) + patch * .38 - hollow * .18)
        color.copy(green).lerp(dry, meadow * ground.patchAmount)
        if (crest) color.lerp(crest.color, smooth(crest.from, crest.to, h) * crest.amount)
        color.lerp(rock, Math.max(smooth(.06, .31, slope + patch * .04), smooth(90, 310, h) * .8))
        if (h < 9) color.lerp(sand, 1 - smooth(1, 8 + patch, h))
        color.multiplyScalar((.93 + .11 * patch - .16 * hollow) * (h < 0 ? .26 + .74 * smooth(-5, 0, h) : 1))
        buffers.positions.push(x, h, y)
        buffers.normals.push(normal.x * 32767, normal.y * 32767, normal.z * 32767)
        buffers.colors.push(Math.min(1, color.r) * 65535, Math.min(1, color.g) * 65535, Math.min(1, color.b) * 65535)
    }
    // 草地と踏み跡までの符号付き距離。道の両側をまたぐ粗い三角形でも中心線を補間できる。
    const pathCenters = trail && Array.from({ length: field.size }, (_, i) => trail(MAP_MIN + i * MESH_STEP))
    const cover = (positions: number[], paths?: number[]) => {
        const data = new Int8Array(positions.length)
        for (let i = 0, k = 0; i < positions.length; i += 3) {
            data[k++] = grassland ? 127 : 0
            const center = paths?.[(i / 3) % field.size]
            const offset = center === undefined ? 32 : positions[i + 2]! - center
            data[k++] = Number.isFinite(offset) ? 127 : 0
            data[k++] = Math.round(127 * Math.max(-1, Math.min(1, offset / 32)))
        }
        return new THREE.Int8BufferAttribute(data, 3, true)
    }
    // 座標はそのまま、法線と色は正規化した16ビット。模様は座標から引くのでUVを持たない。
    const attributesOf = (buffers: Buffers, paths?: number[]) => ({
        position: new THREE.Float32BufferAttribute(buffers.positions, 3),
        cover: cover(buffers.positions, paths),
        normal: new THREE.Int16BufferAttribute(buffers.normals, 3, true),
        color: new THREE.Uint16BufferAttribute(buffers.colors, 3, true),
    })
    const mesh = (buffers: Buffers, name: string) => {
        const geometry = new THREE.BufferGeometry()
        for (const [name, attr] of Object.entries(attributesOf(buffers))) geometry.setAttribute(name, attr)
        geometry.setIndex(buffers.indices)
        const object = new THREE.Mesh(geometry, material)
        object.name = name; object.receiveShadow = true
        return object
    }
    const central = make(), { size } = field
    for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) vertex(central, MAP_MIN + i * MESH_STEP, MAP_MIN + j * MESH_STEP)
    // 戦場の地面は区画に分け、区画ごとに細かい網と粗い網を持つ（頂点はすべての区画で共有する）。
    // 粗い網はマスの中心（奇数番目の頂点）を残す: 川底はマスの中心がいちばん低いので、細い川が途切れない。区画の境目も奇数番目に置く。
    const bounds = [0]
    for (let b = 1 + TERRAIN_CHUNK; b < size - 1 - TERRAIN_CHUNK / 2; b += TERRAIN_CHUNK) bounds.push(b)
    bounds.push(size - 1)
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k)
    const kept = (stops: number[]) => stops.filter(i => i % 2 === 1 || i === 0 || i === size - 1)
    const plans: { fine: number[]; coarse: number[]; box: THREE.Box3 }[] = []
    for (let cj = 0; cj < bounds.length - 1; cj++) for (let ci = 0; ci < bounds.length - 1; ci++) {
        const xs = range(bounds[ci]!, bounds[ci + 1]!), ys = range(bounds[cj]!, bounds[cj + 1]!)
        let low = Infinity, high = -Infinity
        for (const j of ys) for (const i of xs) { const h = central.positions[(j * size + i) * 3 + 1]!; low = Math.min(low, h); high = Math.max(high, h) }
        const box = new THREE.Box3(
            new THREE.Vector3(MAP_MIN + xs[0]! * MESH_STEP, low, MAP_MIN + ys[0]! * MESH_STEP),
            new THREE.Vector3(MAP_MIN + xs[xs.length - 1]! * MESH_STEP, high, MAP_MIN + ys[ys.length - 1]! * MESH_STEP))
        plans.push({ fine: terrainIndices(xs, ys, size), coarse: terrainIndices(kept(xs), kept(ys), size), box })
    }
    // Cap radial spacing so distant slopes do not turn into long, angular triangles.
    const surround = make(), half = (MAP_MAX - MAP_MIN) / 2, sideSteps = size - 1, ringSize = sideSteps * 4
    const radii = [half]
    let radius = half
    while (radius < LANDSCAPE_RADIUS) {
        radius = Math.min(LANDSCAPE_RADIUS, radius + Math.min(40, Math.max(12, (radius - half) * .055)))
        radii.push(radius)
    }
    radii.forEach((r, ring) => {
        for (let side = 0; side < 4; side++) for (let i = 0; i < sideSteps; i++) {
            const t = i / sideSteps * 2 - 1
            const x = side === 0 ? t : side === 1 ? 1 : side === 2 ? -t : -1
            const y = side === 0 ? -1 : side === 1 ? t : side === 2 ? 1 : -t
            vertex(surround, TERRAIN_CENTER + x * r, TERRAIN_CENTER + y * r)
        }
        if (ring === 0) return
        for (let i = 0; i < ringSize; i++) {
            const a = (ring - 1) * ringSize + i, b = (ring - 1) * ringSize + (i + 1) % ringSize
            surround.indices.push(a, b, a + ringSize, b, b + ringSize, a + ringSize)
        }
    })
    const attributes = attributesOf(central, pathCenters)
    // 根元にたまる暗い腐葉土。樹冠の動的な影と分け、伐採後も土の色は残す。
    const forestFloor = (trees: { x: number; z: number; scale: number }[]) => {
        if (!grassland) return
        const colors = attributes.color.array
        for (const tree of trees) {
            const x = (tree.x - MAP_MIN) / MESH_STEP, z = (tree.z - MAP_MIN) / MESH_STEP
            const radius = Math.min(2.4, tree.scale * 1.65)
            for (let j = Math.ceil(z - radius); j <= z + radius; j++) for (let i = Math.ceil(x - radius); i <= x + radius; i++) {
                if (i <= 0 || i >= size - 1 || j <= 0 || j >= size - 1) continue
                const falloff = 1 - ((i - x) ** 2 + (j - z) ** 2) / (radius * radius)
                if (falloff <= 0) continue
                const k = (j * size + i) * 3, weight = falloff * falloff
                colors[k]! *= 1 - .24 * weight
                colors[k + 1]! *= 1 - .48 * weight
                colors[k + 2]! *= 1 - .43 * weight
            }
        }
    }
    const terrain = new THREE.Group()
    terrain.name = 'battlefield-terrain'
    const geometries: THREE.BufferGeometry[] = []
    const chunks = plans.map(({ fine, coarse, box }) => {
        const sphere = box.getBoundingSphere(new THREE.Sphere())
        const [near, far] = [fine, coarse].map(indices => {
            const geometry = new THREE.BufferGeometry()
            for (const [name, attribute] of Object.entries(attributes)) geometry.setAttribute(name, attribute)
            geometry.setIndex(indices)
            // 頂点は全区画で共有しているので、範囲は区画の分だけを渡す（自動で求めると戦場全体になる）。
            geometry.boundingBox = box; geometry.boundingSphere = sphere
            geometries.push(geometry)
            const object = new THREE.Mesh(geometry, material)
            object.receiveShadow = true
            terrain.add(object)
            return object
        }) as [THREE.Mesh, THREE.Mesh]
        // 地面の点を拾うとき（クリックした地点など）は、表示に関わらず細かい網だけを調べる。
        far.visible = false
        far.raycast = () => {}
        return { near, far, box, coarse: false }
    })
    const update = (camera: THREE.Vector3, scale: number) => {
        for (const chunk of chunks) {
            const coarse = detailLevel(LOD.terrain, chunk.box.distanceToPoint(camera), Number(chunk.coarse), scale) === 1
            if (coarse === chunk.coarse) continue
            chunk.coarse = coarse
            chunk.near.visible = !coarse
            chunk.far.visible = coarse
        }
    }
    const surroundings = mesh(surround, 'surrounding-landscape')
    // Sample the rendered triangles, including the coarser distant rings, so scenery
    // and camera clearance use the actual surface rather than the source noise.
    const positions = surroundings.geometry.getAttribute('position')
    const triangle = (x: number, y: number, a: number, b: number, c: number) => {
        const ax = positions.getX(a), az = positions.getZ(a)
        const bx = positions.getX(b) - ax, bz = positions.getZ(b) - az
        const cx = positions.getX(c) - ax, cz = positions.getZ(c) - az
        const determinant = bx * cz - bz * cx
        const u = ((x - ax) * cz - (y - az) * cx) / determinant
        const v = (bx * (y - az) - bz * (x - ax)) / determinant
        return { u, v, height: positions.getY(a) * (1 - u - v) + positions.getY(b) * u + positions.getY(c) * v }
    }
    const heightAt = (x: number, y: number) => {
        if (landscape.inside(x, y)) return landscape.heightAt(x, y)
        const dx = x - TERRAIN_CENTER, dy = y - TERRAIN_CENTER, r = Math.max(Math.abs(dx), Math.abs(dy))
        if (r > LANDSCAPE_RADIUS) return landscape.heightAt(x, y)
        let low = 0, high = radii.length - 1
        while (high - low > 1) {
            const middle = (low + high) >> 1
            if (radii[middle]! <= r) low = middle
            else high = middle
        }
        const side = dy <= -Math.abs(dx) ? 0 : dx >= Math.abs(dy) ? 1 : dy >= Math.abs(dx) ? 2 : 3
        const t = (side === 0 ? dx : side === 1 ? dy : side === 2 ? -dx : -dy) / r
        const i = side * sideSteps + Math.min(sideSteps - 1, Math.floor((t + 1) * .5 * sideSteps))
        const a = low * ringSize + i, b = low * ringSize + (i + 1) % ringSize
        const sample = triangle(x, y, a, b, a + ringSize)
        return sample.u >= -1e-5 && sample.v >= -1e-5 && sample.u + sample.v <= 1 + 1e-5
            ? sample.height : triangle(x, y, b, b + ringSize, a + ringSize).height
    }
    return { terrain, surroundings, heightAt, forestFloor, update, destroy() { geometries.forEach(g => g.dispose()); surroundings.geometry.dispose() } }
}
