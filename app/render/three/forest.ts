import * as THREE from 'three'
import { createTreeOverview } from './treeOverview'
import { createTreeCulling } from '../performance/shadows'
import { detailLevel, LOD } from '../performance/lod'
import { connectCrowns, connectTrunks, treeDetailUpdater, type Crown } from './treeLod'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { ModelKit } from './models'
import type { MapTheme } from './mapTheme'
import { applyBranchSnow, applyPlantSnow } from './snowCover'
import { drawSpray, drawWoodlandCrown } from './treeSurface'
import { TILE_PX } from '../../game/constants'
import type { FortCell } from '../../types/game'

type ForestKit = { surfaces: Pick<ModelKit['surfaces'], 'bark'> }
type Tree = { x: number; z: number; h: number; scale: number }
/** 木の部品のメッシュと、木1本あたりのインスタンス数。 */
type TreePart = [THREE.InstancedMesh, number]
/** 木1本ぶんのインスタンス（メッシュとその番号）。 */
type TreeInstance = [THREE.InstancedMesh, number]

/** 木を描き、マスを指定して消せるようにする（拠点の建設で切り払う）。切り株は残さない。 */
export function createForest(trees: Tree[], kit: ForestKit, style: MapTheme['trees'] = { style: 'broadleaf', outsideCount: 0 }) {
    const { group, samples, parts, locate, update, cull, clearOverview, destroy } = createTrees(trees, kit, style)
    const instancesOf = locate ?? ((tree: number) => (parts ?? []).flatMap(([mesh, perTree]) => Array.from({ length: perTree }, (_, k) => [mesh, tree * perTree + k] as TreeInstance)))
    const treesInCell = new Map<string, number[]>()
    trees.forEach((tree, i) => {
        const key = `${Math.round(tree.x / TILE_PX)},${Math.round(tree.z / TILE_PX)}`
        treesInCell.set(key, [...treesInCell.get(key) ?? [], i])
    })
    const felled = new Set<string>()
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
    const originals: { mesh: THREE.InstancedMesh; index: number; matrix: THREE.Matrix4 }[] = []
    return {
        group, destroy, cull, samples: samples ?? [],
        /** カメラの位置に合わせて木の細かさを切り替える。 */
        update(camera: THREE.Vector3, scale = 1) { update?.(camera, scale) },
        fell(cells: FortCell[]) {
            let changed = false
            for (const { gx, gy } of cells) {
                const key = `${gx},${gy}`
                if (felled.has(key)) continue
                felled.add(key)
                const trees = treesInCell.get(key)
                if (!trees?.length) continue
                if (!changed) clearOverview?.()
                changed = true
                for (const tree of trees) for (const [mesh, index] of instancesOf(tree)) {
                    const matrix = new THREE.Matrix4()
                    mesh.getMatrixAt(index, matrix)
                    originals.push({ mesh, index, matrix })
                    mesh.setMatrixAt(index, hidden)
                    mesh.instanceMatrix.needsUpdate = true
                }
            }
            return changed
        },
        /** 切り払った木を元に戻す（同じ地図で戦い直すとき）。 */
        regrow() {
            const changed = originals.length > 0
            if (changed) clearOverview?.()
            for (const { mesh, index, matrix } of originals) {
                mesh.setMatrixAt(index, matrix)
                mesh.instanceMatrix.needsUpdate = true
            }
            originals.length = 0
            felled.clear()
            return changed
        },
    }
}

/**
 * 小枝に積もった雪の塊の絵。丸い塊を枝に沿って重ね、輪郭をふっくらさせる。
 * 塊の上側を明るく下側を暗く塗り、雪の素材がこの濃淡で厚みを見せる（色は素材が雪の白にする）。
 */
function drawSnowClumps(ctx: CanvasRenderingContext2D) {
    const clumps = [[64, 108, 14], [57, 92, 13], [71, 80, 14], [62, 64, 15], [69, 48, 13], [62, 33, 12], [66, 24, 9]]
    for (const [x, y, r] of clumps) {
        const shade = ctx.createRadialGradient(x! - r! * .2, y! - r! * .45, r! * .1, x!, y!, r!)
        shade.addColorStop(0, '#ffffff'); shade.addColorStop(.65, '#d9d9d9'); shade.addColorStop(1, '#8c8c8c')
        ctx.fillStyle = shade
        ctx.beginPath(); ctx.arc(x!, y!, r!, 0, Math.PI * 2); ctx.fill()
    }
}

/** 葉のついた小枝の絵。根元が絵の下端にある。snowy は葉の代わりに積もった雪の塊を描く。 */
function createLeafMap(kind: 'broadleaf' | 'woodland' | 'snowy' | 'pine' = 'broadleaf') {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = kind === 'snowy' ? 128 : 512
    const ctx = canvas.getContext('2d')!
    if (kind === 'snowy') drawSnowClumps(ctx)
    else if (kind === 'woodland') drawWoodlandCrown(ctx)
    else drawSpray(ctx, kind === 'pine')
    const leafMap = new THREE.CanvasTexture(canvas)
    leafMap.colorSpace = THREE.SRGBColorSpace
    leafMap.anisotropy = 4
    return leafMap
}

/** カメラを枝の中に入れたとき、ほぼ真横から見た葉の板が画面を横切るのを防ぐ。 */
function softenCloseLeaves(material: THREE.Material, kind: 'broadleaf' | 'woodland' | 'pine' = 'broadleaf') {
    material.customProgramCacheKey = () => `leaves:${kind}`
    material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', `
            // 光源用に丸めた法線と区別して、実際の面を横から見る角度を求める。
            vec3 leafFace = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
            float facing = abs(dot(leafFace, normalize(vViewPosition)));
            float edgeFade = 19. * (1. - smoothstep(.10, .42, facing));
            diffuseColor.a *= smoothstep(9. + edgeFade, 16. + edgeFade, 1. / gl_FragCoord.w);
            #include <alphatest_fragment>`)
        // 樹冠の外向きに整えた法線は裏から見ても反転させず、葉裏だけを少し暗くする。
        if (kind !== 'broadleaf') shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `
            #include <normal_fragment_begin>
            normal *= faceDirection;
            if (!gl_FrontFacing) diffuseColor.rgb *= ${kind === 'pine' ? '.54' : '.78'};
        `)
    }
}

// 林のまとまりごとに緑の色調を変え、同じ場所では遠近を問わず同じ色にする。
function foliageColor(color: THREE.Color, x: number, z: number, tree: number) {
    const grove = Math.sin(x * .019 + Math.sin(z * .023)) * Math.cos(z * .031)
    return color.setHSL(.235 + .066 * grove + .036 * Math.sin(tree), .26, .51 - .08 * grove + .105 * Math.sin(tree * 2.8))
}

/**
 * 葉を緑が見えないくらいの雪で覆う。葉の絵の濃淡は少しだけ残して葉の形を見せ、木の中の位置で雪の厚みにむらをつける。
 * 下を向いた面は影になるので、青みのある灰色にする。
 */
function addSnowCover(material: THREE.Material) {
    material.onBeforeCompile = shader => {
        shader.vertexShader = `varying vec3 vSnowWorld;\n` + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
            vSnowWorld = (instanceMatrix * vec4(transformed, 1.0)).xyz;`)
        shader.fragmentShader = `varying vec3 vSnowWorld;\n` + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
            float snowDepth = sin(vSnowWorld.x * .62 + sin(vSnowWorld.z * .41) * 1.7) * sin(vSnowWorld.z * .67 + vSnowWorld.y * .5);
            float snowLight = (gl_FrontFacing ? 1.0 : .82) * (.95 + .04 * snowDepth) * (.6 + .42 * dot(diffuseColor.rgb, vec3(.333)));
            diffuseColor.rgb = vec3(.95, .97, 1.0) * snowLight;`)
    }
}

/** 雪が降り続いたときに白くなる葉の高さの範囲（木の形の中での高さ）。森林の木は根元、広葉樹は樹冠の中心が 0。 */
const WOODLAND_SNOW = { low: 6, high: 30 }
const BROADLEAF_SNOW = { low: -10, high: 10 }

/** 森林の木の寸法（木の大きさ1のとき）。太枝は下ほど長く水平に近く、上ほど短く立つ。 */
const WOODLAND = {
    trunk: { height: 22, base: .95, top: .12 },
    bough: { lowest: 9, highest: 20, longest: 6, shortest: 2.5, flattest: 25, steepest: 50, base: .42, tip: .2 },
    twig: { longest: 2.8, shortest: 1.8, spread: .75, base: .17 },
    /** 葉の板の幅と長さ。絵の透明な余白は切り落とす。 */
    leaf: { width: 13, length: 10 },
}

// 太枝と梢は全段階で同じ番号を使う。最遠景は影の枚数を減らし、輪郭に必要な房を残す。
const WOODLAND_LEVELS = [
    { boughs: true, twigs: true, twigLeaves: true, width: 1, tips: 4, trunkSides: 5, shadowEvery: 3 },
    { boughs: true, twigs: false, twigLeaves: true, width: 1.18, tips: 4, trunkSides: 5, shadowEvery: 3 },
    { boughs: false, twigs: false, twigLeaves: false, width: 1.58, tips: 4, trunkSides: 5, shadowEvery: 2 },
    { boughs: false, twigs: false, twigLeaves: false, width: 1.83, tips: 1, trunkSides: 3, shadowEvery: 3 },
]
const TREE_CHUNK = 320

/** どの向き・詳細度でも枝先まで入る円柱。区画の範囲を作るときに木ごとの高さと倍率を反映する。 */
function treeBounds(shapes: THREE.BufferGeometry[]) {
    let radius = 0, low = 0, high = 0
    for (const geometry of shapes) {
        const p = geometry.getAttribute('position')
        for (let i = 0; i < p.count; i++) {
            radius = Math.max(radius, Math.hypot(p.getX(i), p.getZ(i)))
            low = Math.min(low, p.getY(i))
            high = Math.max(high, p.getY(i))
        }
    }
    const point = new THREE.Vector3()
    return (box: THREE.Box3, tree: THREE.Object3D) => {
        const { x, y, z } = tree.position
        // 傾いた幹の中心軸をインスタンス行列から取り、横幅と奥行きの大きい方で囲う。
        const e = tree.matrix.elements, dx = e[4]!, dy = e[5]!, dz = e[6]!
        const r = radius * Math.max(tree.scale.x, tree.scale.z)
        const rise = radius * Math.hypot(e[1]!, e[9]!)
        box.expandByPoint(point.set(x + Math.min(dx * low, dx * high) - r, y + low * dy - rise, z + Math.min(dz * low, dz * high) - r))
        box.expandByPoint(point.set(x + Math.max(dx * low, dx * high) + r, y + high * dy + rise, z + Math.max(dz * low, dz * high) + r))
    }
}

/** 絵の透明部分を台形に切り落とす。頂点とUVを同じ比率で詰めるので、葉の大きさは変わらない。 */
function leafPlate(width: number, length: number, snowy: boolean, bent = false) {
    const geometry = new THREE.PlaneGeometry(width, length, 1, bent ? 2 : 1)
    const uv = geometry.getAttribute('uv'), position = geometry.getAttribute('position')
    for (let i = 0; i < uv.count; i++) {
        const t = uv.getY(i), half = snowy ? 23 : 34 - 9 * t
        const u = .5 + (uv.getX(i) - .5) * half / 64, v = t * (snowy ? 120 : 126) / 128
        uv.setXY(i, u, v)
        const y = (v - .5) * length
        position.setXYZ(i, (u - .5) * width, y, bent ? Math.abs(y) * .18 : 0)
    }
    return geometry
}

/** 樹冠の下は暗く、梢ほど日が当たる。共有形状に焼き込み、木ごとの色と乗算する。 */
function shadeCrown(geometry: THREE.BufferGeometry, woodland: boolean) {
    const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv')
    const tint = new THREE.Uint8BufferAttribute(new Uint8Array(pos.count * 3), 3, true)
    const normals = new THREE.Int16BufferAttribute(new Int16Array(pos.count * 3), 3, true)
    const coords = new THREE.Uint16BufferAttribute(new Uint16Array(pos.count * 2), 2, true)
    geometry.computeBoundingBox()
    const { min, max } = geometry.boundingBox!
    const outward = new THREE.Vector3(), local = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
        const t = (pos.getY(i) - min.y) / (max.y - min.y)
        tint.setXYZ(i, .58 + .42 * t, .66 + .34 * t, .76 + .17 * t)
        if (woodland) {
            // 一枚の面全体が同じ明るさにならないよう、樹冠の丸みに沿って光を受ける。
            outward.set(pos.getX(i), pos.getY(i) - 13, pos.getZ(i)).normalize()
            outward.multiplyScalar(.78).addScaledVector(local.fromBufferAttribute(normal, i), .22).normalize()
            normals.setXYZ(i, outward.x, outward.y, outward.z)
        } else normals.setXYZ(i, normal.getX(i), normal.getY(i), normal.getZ(i))
        coords.setXY(i, uv.getX(i), uv.getY(i))
    }
    geometry.setAttribute('color', tint)
    geometry.setAttribute('normal', normals)
    geometry.setAttribute('uv', coords)
}

/** 房の番号と結合後の頂点・三角形の位置を対応付ける。 */
function mergeLeaves(parts: Map<number, THREE.BufferGeometry>, every: number, woodland = false): Crown {
    const ordered = [...parts]
    const plates: Crown['plates'] = new Map()
    let offset = 0, index = 0
    for (const [id, geometry] of ordered) {
        const count = geometry.getAttribute('position').count
        const size = geometry.index!.count
        plates.set(id, { first: offset, count, index, size })
        offset += count
        index += size
    }
    const geometry = mergeGeometries(ordered.map(([, part]) => part))!
    shadeCrown(geometry, woodland)
    const shadows = Math.ceil(parts.size / every)
    parts.forEach(part => part.dispose())
    return { geometry, shadows, shadowCount: 0, plates }
}

function castTreeShadow(mesh: THREE.InstancedMesh, count: number) {
    if (!count) return
    mesh.castShadow = true
    if (mesh.geometry.index!.count === count) return
    // 全区画で形を共有している。Three.js の各影描画の直後に範囲を戻す。
    const geometry = mesh.geometry
    mesh.onBeforeShadow = () => geometry.setDrawRange(0, count)
    mesh.onAfterShadow = () => geometry.setDrawRange(0, Infinity)
}

/** 幹の裾を広げ、張り出す根の間にくぼみを作る。上半分の枝の付け根は元の位置に保つ。 */
function rootedTrunk(base: number, top: number, height: number, sides: number) {
    // 急な斜面の谷側にも根を埋める。木の背丈によらず半径を基準にする。
    const buried = 4.4 * base / height
    const g = new THREE.CylinderGeometry(top, base, height, sides, 2, true)
    const p = g.getAttribute('position'), uv = g.getAttribute('uv')
    for (let i = 0; i < p.count; i++) {
        const row = Math.floor(i / (sides + 1))
        const y = [1, .105, -buried][row]!
        const angle = uv.getX(i) * Math.PI * 2
        const root = .5 + .5 * Math.cos(angle * 4 + .2)
        const radius = (base + (top - base) * Math.max(y, 0)) * (row === 2 ? 1.4 + 1.64 * root : row === 1 ? 1.03 + .26 * root : 1)
        p.setXYZ(i, Math.sin(angle) * radius + (row === 1 ? base * .18 : 0), y * height, Math.cos(angle) * radius)
        uv.setY(i, Math.max(y, -.03) + .03 * (1 - y))
    }
    g.computeVertexNormals()
    return g
}

// 下枝、左右に張り出す中段、梢の順で輪郭を作る。遠い段階の枝をすべて近い段階にも含める。
const pineOutline = [0, 1, 2, 4, 11, 13, 17, 22, 24, 26, 31, 35, 37, 42]
const pineFar = [...pineOutline, 7, 9, 15, 20, 27, 33, 39, 41]
const pineMiddle = [...pineFar, 3, 5, 6, 8, 10, 16, 18, 21, 28, 29, 38, 43]
const PINE_BRANCHES = [Array.from({ length: 44 }, (_, i) => i), pineMiddle, pineFar, pineOutline]

/** 常緑樹。下の枝は羽のように左右へ広がって垂れ、上ほど枝の間隔を詰めて梢を立てる。 */
function buildPine(level: number) {
    // 幹の下から上までの44本を基準に、向きと高さが偏らないよう段階的に間引く。
    const plates = new Map<number, THREE.BufferGeometry>()
    let wood: THREE.BufferGeometry = level === 0 ? rootedTrunk(.88, .06, 32, 7)
        : new THREE.ConeGeometry(.9, 32, level === 3 ? 3 : 5, 1, true).translate(0, 16, 0)
    const woodShadowCount = level === 3 ? 0 : wood.index!.count
    for (const i of PINE_BRANCHES[level]!) {
        const t = i / 43, a = i * 2.4 + .35 * Math.sin(5.23 * i)
        const span = 1 - .51 * t - .18 * t ** 4, length = (10.8 + 1.35 * Math.sin(i * 3.77)) * span
        const width = [19, 22, 29, 39][level]! * (1 - .38 * t - .37 * t ** 6)
        // 近景では中央の軸を残し、左右の小枝を下に折る。中心線は必ず幹から出る。
        const folded = level === 0 && i < 16
        const branch = new THREE.PlaneGeometry(width, length, folded ? 2 : 1, 1)
        const p = branch.getAttribute('position'), uv = branch.getAttribute('uv')
        for (let k = 0; k < p.count; k++) {
            const v = uv.getY(k), u = (uv.getX(k) - .5) * (.54 - .22 * v)
            const drop = folded ? Math.abs(u) * width * (.32 + .12 * Math.sin(i)) : 0
            p.setXYZ(k, u * width, v * length, -drop)
            uv.setXY(k, .5 + u, v)
        }
        branch.rotateY(.68 * Math.cos(a * 4))
        branch.rotateX(-Math.PI / 2 - .42 + .64 * t + 1.14 * t ** 5 + .43 * Math.sin(i * 3.52))
        branch.rotateY(a)
        branch.translate(0, 6.4 + 23.4 * t + Math.sin(a * 3) * .49, 0)
        branch.computeVertexNormals()
        plates.set(i, branch)
    }
    if (level === 0) {
        const limbs = [wood]
        for (let i = 0; i < 8; i++) {
            const length = 3 + 2 * Math.sin(i * 4.1)
            const branch = new THREE.ConeGeometry(.16, length, 3, 1, true).translate(0, length / 2, 0)
            branch.rotateX(1.8 + .2 * Math.cos(i)).rotateY(i * 2.4).translate(0, 4.2 + i * .94, 0)
            limbs.push(branch)
        }
        wood = mergeGeometries(limbs)!
        limbs.forEach(limb => limb.dispose())
    }
    const crown = mergeLeaves(plates, level === 0 ? 4 : level === 1 ? 3 : 5)
    return { woodGeometry: wood, crown, woodShadowCount }
}

/**
 * 森林の木の形を1本ぶん作る。幹から太枝、太枝から小枝が分かれ、葉の板は根元を枝につけて枝先の向きへ伸ばす。
 * 三角形を増やさないよう、枝は先細りの三角錐にする。
 */
function buildWoodlandTree(detail: typeof WOODLAND_LEVELS[number], snowy: boolean) {
    const { trunk, bough, twig, leaf } = WOODLAND
    const boughCount = snowy ? 8 : 7
    const up = new THREE.Vector3(0, 1, 0)
    const wood: THREE.BufferGeometry[] = [], fineTwigs: THREE.BufferGeometry[] = [], plates = new Map<number, THREE.BufferGeometry>()
    const limb = (parts: THREE.BufferGeometry[], start: THREE.Vector3, direction: THREE.Vector3, length: number, base: number, tip = 0, sides = 3) => {
        const geometry = new THREE.CylinderGeometry(tip, base, length, sides, 1, true).translate(0, length / 2, 0)
        geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, direction)).translate(start.x, start.y, start.z)
        parts.push(geometry)
    }
    /** 根元を base に置いた葉の板。空へ面を向け、向きに合わせて少しひねる。 */
    const plate = (id: number, base: THREE.Vector3, direction: THREE.Vector3, roll: number, root = base) => {
        const phase = id * 4.71 + roll
        const length = snowy ? leaf.length : 8.6 + 1.25 * Math.sin(phase)
        // 太枝や小枝を省く時も先端を動かさず、付け根だけを幹・太枝まで延長する。
        const along = direction.clone().normalize().multiplyScalar(length).add(base).sub(root)
        const reach = along.length()
        along.normalize()
        const geometry = snowy ? leafPlate(leaf.width * detail.width, reach, true)
            : new THREE.PlaneGeometry((9.3 + Math.cos(phase)) * detail.width, reach)
        geometry.translate(0, reach / 2, 0)
        const face = up.clone().addScaledVector(along, -up.dot(along)).normalize().applyAxisAngle(along, roll)
        const side = along.clone().cross(face)
        geometry.applyMatrix4(new THREE.Matrix4().makeBasis(side, along, face).setPosition(root))
        plates.set(id, geometry)
    }
    /** 水平に turn だけ振り、rise だけ起こした向き。 */
    const turned = (direction: THREE.Vector3, turn: number, rise: number) => direction.clone().applyAxisAngle(up, turn).setY(direction.y + rise).normalize()

    if (detail.twigs && !snowy) wood.push(rootedTrunk(trunk.base, trunk.top, trunk.height, 7))
    else limb(wood, new THREE.Vector3(), up, trunk.height, trunk.base, detail.boughs ? trunk.top : 0, detail.trunkSides)
    for (let b = 0; b < boughCount; b++) {
        const t = b / (boughCount - 1), angle = b * 2.399963 + (snowy ? 0 : .27 * Math.sin(b * 7.51))
        const elevation = (bough.flattest + (bough.steepest - bough.flattest) * t) * Math.PI / 180
        const direction = new THREE.Vector3(Math.cos(angle) * Math.cos(elevation), Math.sin(elevation), Math.sin(angle) * Math.cos(elevation))
        const lowest = snowy ? bough.lowest : 10.5
        const start = new THREE.Vector3(0, lowest + (bough.highest - lowest) * t, 0)
        const length = bough.longest + (bough.shortest - bough.longest) * t + (snowy ? 0 : 1.5 * Math.sin(3.5 * t))
        if (detail.boughs) limb(wood, start, direction, length, bough.base + (bough.tip - bough.base) * t)
        const base = start.clone().addScaledVector(direction, length * .95)
        const rise = snowy ? -.25 : .09 + .24 * Math.sin(b * 3.6)
        plate(b * 5, base, turned(direction, 0, rise), Math.cos(b * 2.7) * .65, detail.boughs ? base : start)
        // 下に垂れる枝は、遠景でも樹冠の下端の輪郭に残す。
        if (!detail.twigLeaves && (snowy || b !== 0)) continue
        for (const side of [-1, 1]) {
            const twigStart = start.clone().addScaledVector(direction, length * (side < 0 ? .5 : .72))
            const twigDirection = turned(direction, side * twig.spread, .05)
            const twigLength = twig.longest + (twig.shortest - twig.longest) * t
            // 手前の広葉樹は片側の小枝を葉の絵に含め、幹の根張りに面数を回す。
            const hasTwig = snowy || side === 1
            if (!detail.twigLeaves && side > 0) continue
            if (detail.twigs && hasTwig) limb(fineTwigs, twigStart, twigDirection, twigLength, twig.base)
            const twigBase = hasTwig ? twigStart.clone().addScaledVector(twigDirection, twigLength * .95) : twigStart
            const id = b * 5 + (side < 0 ? 1 : 3)
            if (detail.twigLeaves) plate(id, twigBase, turned(twigDirection, 0, snowy ? -.2 : .39 * side - .19),
                side * (.8 + .53 * Math.sin(b * 1.7)), detail.twigs ? twigBase : twigStart)
            if (detail.twigs || (!snowy && b < 3 && side < 0)) {
                const fork = hasTwig ? twigStart.clone().addScaledVector(twigDirection, twigLength * .45) : twigStart
                plate(id + 1, fork, turned(twigDirection, side * .9, snowy ? -.05 : -.82), Math.cos(b * 2.1) * side, detail.boughs ? fork : start)
            }
        }
    }
    for (let k = 0; k < detail.tips; k++) {
        const angle = k * Math.PI / 2 + .4 + (snowy ? 0 : .28 * Math.sin(k * 8))
        const tip = new THREE.Vector3(Math.cos(angle), snowy ? .4 : .88 + .52 * Math.cos(k * 2), Math.sin(angle))
        plate(boughCount * 5 + k, new THREE.Vector3(0, trunk.height - .6, 0), tip, k * .3)
    }
    // 影には幹と太枝だけを残す。細枝は葉の陰に隠れるので通常描画の末尾にまとめる。
    const woodShadowCount = detail.trunkSides > 3 ? wood.reduce((n, g) => n + g.index!.count, 0) : 0
    wood.push(...fineTwigs)
    const woodGeometry = mergeGeometries(wood)!
    const crown = mergeLeaves(plates, detail.shadowEvery, !snowy)
    wood.forEach(g => g.dispose())
    return { woodGeometry, crown, woodShadowCount }
}

function treeViews(group: THREE.Group, chunks: Parameters<typeof treeDetailUpdater>[1], policy: typeof LOD.woodland | typeof LOD.broadleaf) {
    const overview = createTreeOverview(group, chunks)
    const update = treeDetailUpdater(group, chunks, policy)
    const cull = createTreeCulling(chunks)
    return {
        clearOverview: overview.clear,
        dispose: overview.dispose,
        update(camera: THREE.Vector3, scale: number) {
            overview.clear()
            update(camera, scale)
        },
        cull(camera: THREE.Camera, offset: THREE.Vector3, light?: THREE.Frustum) {
            if (light) overview.pack(camera, light)
            else {
                overview.clear()
                cull(camera, offset)
            }
        },
    }
}

/**
 * 森林の木。数が桁違いに多いので、形は段階ごとに1本ぶんだけ作って共有し、向きと大きさだけを変える。
 * 木を区画に分けて画面外の区画を描かず、区画ごとにカメラからの距離で段階を切り替える。
 */
function createWoodlandTrees(trees: Tree[], kit: ForestKit, kind: 'woodland' | 'snowy' | 'pine' = 'woodland') {
    const snowy = kind === 'snowy', pine = kind === 'pine'
    const bark = pine ? kit.surfaces.bark.clone() : kit.surfaces.bark
    if (pine) bark.color.set(0x6a513e)
    const group = new THREE.Group()
    const leafMap = createLeafMap(kind)
    const leafMaterial = new THREE.MeshLambertMaterial({
        map: leafMap, vertexColors: true, alphaTest: .25, alphaToCoverage: true,
        side: THREE.DoubleSide, color: snowy ? 0xffffff : pine ? 0xc4c6c7 : 0xbbb9a7,
    })
    // 雪原の木ははじめから雪をかぶっている。ほかの地形の木は、雪が降り続くと梢から白くなる。
    if (snowy) addSnowCover(leafMaterial)
    else {
        softenCloseLeaves(leafMaterial, kind)
        applyPlantSnow(leafMaterial, WOODLAND_SNOW.low, WOODLAND_SNOW.high)
    }
    const levels = WOODLAND_LEVELS.map((detail, i) => pine ? buildPine(i) : buildWoodlandTree(detail, snowy))
    connectCrowns(levels.map(level => level.crown), pine)
    for (let i = 0; i < levels.length - 1; i++) {
        const rooted = i === 0 && !snowy
        connectTrunks(levels[i]!.woodGeometry, levels[i + 1]!.woodGeometry,
            rooted ? 7 : WOODLAND_LEVELS[i]!.trunkSides, WOODLAND_LEVELS[i + 1]!.trunkSides, rooted)
    }
    const expand = treeBounds(levels.flatMap(level => [level.woodGeometry, level.crown.geometry]))

    const byChunk = new Map<string, number[]>()
    trees.forEach((tree, i) => {
        const key = `${Math.floor(tree.x / TREE_CHUNK)},${Math.floor(tree.z / TREE_CHUNK)}`
        if (!byChunk.has(key)) byChunk.set(key, [])
        byChunk.get(key)!.push(i)
    })
    const dummy = new THREE.Object3D(), color = new THREE.Color()
    const where: TreeInstance[] = []
    const meshes: THREE.InstancedMesh[] = []
    const chunks = [...byChunk.values()].map(members => {
        // 段階どうしで同じ配置を共有する（拠点の建設で木を消すと全段階から消える）。
        const matrices = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 16), 16)
        const colors = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 3), 3)
        const box = new THREE.Box3()
        members.forEach((tree, local) => {
            const { x, z, h, scale } = trees[tree]!
            dummy.position.set(x, h - .3, z)
            if (snowy) {
                dummy.rotation.set(0, tree * 1.7, 0)
                dummy.scale.set(scale, scale * (1 + .15 * Math.sin(tree)), scale)
            } else {
                // 木を増減しても隣の木の姿が変わらないよう、ばらつきは根元の座標で決める。
                const phase = x * 2.171 + z * 1.273
                const lean = pine ? .042 : .135
                dummy.rotation.set(lean * Math.sin(phase), phase, lean * .7 * Math.cos(z * 2.53), 'YXZ')
                const width = scale * (1 + .115 * Math.cos(phase * 2.79))
                dummy.scale.set(width, scale * (1.12 + .24 * Math.sin(x * 3.2 - z * 1.7)), width * (.94 + .14 * Math.sin(phase)))
            }
            dummy.updateMatrix(); dummy.matrix.toArray(matrices.array, local * 16)
            // 雪の白を濁らせないよう、雪の木は明るさだけを変える。
            if (snowy) color.setScalar(.9 + .1 * Math.sin(tree * 2.8))
            else if (pine) color.setHSL(.3, .16, .45 + .09 * Math.sin(x + 3.8 * z))
            else foliageColor(color, x, z, x * 1.1 + z * .91)
            color.toArray(colors.array, local * 3)
            expand(box, dummy)
        })
        box.expandByScalar(.1)
        const sphere = box.getBoundingSphere(new THREE.Sphere())
        const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material) => {
            const mesh = new THREE.InstancedMesh(geometry, material, members.length)
            mesh.instanceMatrix = matrices
            mesh.boundingSphere = sphere
            mesh.matrixAutoUpdate = false
            meshes.push(mesh)
            return mesh
        }
        const views = levels.map(({ woodGeometry, crown, woodShadowCount }, level) => {
            const wood = instanced(woodGeometry, bark)
            wood.receiveShadow = true
            castTreeShadow(wood, woodShadowCount)
            const leaves = instanced(crown.geometry, leafMaterial)
            leaves.instanceColor = colors
            leaves.receiveShadow = true
            castTreeShadow(leaves, crown.shadowCount)
            const view = new THREE.Group()
            view.matrixAutoUpdate = false
            view.add(wood, leaves)
            if (level === 0) members.forEach((tree, local) => { where[tree] = [wood, local] })
            return view
        })
        // 表示する段階だけをシーンに入れる（入っていない段階は、毎フレームの行列の更新と描画の走査の対象にならない）。
        group.add(views[0]!)
        return { views, box, level: 0 }
    })
    const views = treeViews(group, chunks, LOD.woodland)
    return { group, samples: chunks[0]?.views ?? [], update: views.update, cull: views.cull, clearOverview: views.clearOverview, locate: (tree: number): TreeInstance[] => [where[tree]!], destroy() {
        views.dispose()
        meshes.forEach(mesh => mesh.dispose())
        if (pine) bark.dispose()
        for (const { woodGeometry, crown } of levels) { woodGeometry.dispose(); crown.geometry.dispose() }
        leafMaterial.dispose(); leafMap.dispose()
    } }
}

function createTrees(trees: Tree[], kit: ForestKit, style: NonNullable<MapTheme['trees']>): { group: THREE.Group; samples?: THREE.Group[]; parts?: TreePart[]; cull?: ReturnType<typeof treeViews>['cull']; clearOverview?: () => void; locate?: (tree: number) => TreeInstance[]; update?: (camera: THREE.Vector3, scale: number) => void; destroy(): void } {
    if (style.style === 'palm') return createPalms(trees, kit)
    if (style.style === 'dead') return createDeadTrees(trees, kit, style.barkColor ?? 0x4d463e)
    if (style.style === 'snowy') return createWoodlandTrees(trees, kit, 'snowy')
    const deciduous = style.style === 'woodland' ? createWoodlandTrees : createBroadleafTrees
    const ratio = style.pineRatio
    if (!ratio) return deciduous(trees, kit)

    // 針葉樹は周囲にまとまって生える。伐採時は元の木の番号から各樹種内の番号を引く。
    const firs: Tree[] = [], others: Tree[] = []
    const indices = trees.map(tree => {
        const grove = Math.sin(tree.x * .024) * Math.cos(tree.z * .019)
        const value = Math.sin(tree.x * 12.9898 + tree.z * 78.233) * 43758.5453
        // 負の番号は針葉樹（-1から）、0以上は広葉樹。
        if (value - Math.floor(value) < ratio * (1 + grove)) return -firs.push(tree)
        return others.push(tree) - 1
    })
    if (!firs.length) return deciduous(others, kit)
    const broad = deciduous(others, kit), pine = createWoodlandTrees(firs, kit, 'pine')
    const group = new THREE.Group()
    group.add(broad.group, pine.group)
    return { group, samples: [...broad.samples, ...pine.samples],
        locate(i) { const id = indices[i]!; return id < 0 ? pine.locate(-id - 1) : broad.locate(id) },
        update(camera, scale) { broad.update(camera, scale); pine.update(camera, scale) },
        cull(camera, offset, light) { broad.cull(camera, offset, light); pine.cull(camera, offset, light) },
        clearOverview() { broad.clearOverview(); pine.clearOverview() },
        destroy() { broad.destroy(); pine.destroy() },
    }
}

/** 近景で使う170房から、すでに選んだ房から最も離れた房を順に残し、どの段階も樹冠全体を覆う。 */
function broadleafLayout() {
    const points = Array.from({ length: 170 }, (_, i) => {
        const a = i * 2.399963, v = 1 - 2 * (i + .5) / 170
        const r = Math.sqrt(1 - v * v), radius = .8 + .2 * Math.sin(i * 13.7)
        const center = new THREE.Vector3(Math.cos(a) * r * 7, v * 8, Math.sin(a) * r * 7).multiplyScalar(radius)
        return { i, a, v, center, distance: Infinity }
    })
    const order = []
    let next = points[0]!
    for (let n = 0; n < points.length; n++) {
        const { center } = next
        order.push(next)
        next.distance = 0
        for (const point of points) {
            point.distance = Math.min(point.distance, point.center.distanceToSquared(center))
            if (point.distance > next.distance) next = point
        }
    }
    return order
}

const broadleafPoints = broadleafLayout()

function broadleafCrown(count: number, size: number, shadowEvery: number, bent = false) {
    const parts = new Map<number, THREE.BufferGeometry>()
    for (const { i, a, v, center } of broadleafPoints.slice(0, count)) {
        // 遠い房は縦に引き伸ばさず、横にも広げて樹冠を丸く保つ。
        const spread = 1 + .12 * (size - 1)
        const geometry = leafPlate(4.8 * size * spread, 6 * size / spread, false, bent)
        geometry.rotateZ(Math.sin(i * 4.7) * .53)
        geometry.rotateX(-.55 * v + .26 * Math.cos(i * 1.9))
        geometry.rotateY(a + .8)
        const shrink = 1 - .16 * (size - 1)
        geometry.translate(center.x * shrink, center.y * shrink, center.z * shrink)
        geometry.computeVertexNormals()
        parts.set(i, geometry)
    }
    return mergeLeaves(parts, shadowEvery)
}

/**
 * 広葉樹。木を区画に分けて画面外の区画を描かず、遠くの区画は枝を省いて葉の房の少ない樹冠にする。
 * さらに遠くの区画は、房をもっと減らして大きくし、幹も三角柱にする（木の数が多いので、見渡す視点の重さはこの形の三角形の数で決まる）。
 * どの形も同じ配置を共有する（拠点の建設で木を消すとすべての形から消える）。
 */
function createBroadleafTrees(trees: Tree[], kit: ForestKit) {
    const group = new THREE.Group()
    // A branch spray with individual leaf silhouettes, shared by all crowns.
    const leafMap = createLeafMap()
    const leafMaterial = new THREE.MeshStandardMaterial({ map: leafMap, vertexColors: true, alphaTest: .25, alphaToCoverage: true, side: THREE.DoubleSide, roughness: .95, color: 0xcac7ae })
    softenCloseLeaves(leafMaterial)
    applyPlantSnow(leafMaterial, BROADLEAF_SNOW.low, BROADLEAF_SNOW.high)
    // 戦闘を見下ろす距離では枝を残し、房を1枚の平面にする。接写時だけ房を折り曲げる。
    const nearCrown = broadleafCrown(170, 1, 4, true), middleCrown = broadleafCrown(76, 1.36, 3)
    const farCrown = broadleafCrown(28, 1.9, 2), distantCrown = broadleafCrown(13, 2.85, 3)
    const crowns = [nearCrown, middleCrown, farCrown, distantCrown]
    connectCrowns(crowns)
    const expand = treeBounds(crowns.map(c => c.geometry))
    const trunkGeometry = rootedTrunk(1, .55, 16, 10).scale(1, 1 / 16, 1).translate(0, -.5, 0), farTrunkGeometry = new THREE.CylinderGeometry(.55, 1, 1, 5, 1, true)
    // 俯瞰時の枝と最遠景の幹は、根元が木や地面に埋まる三角錐で描く。
    const distantTrunkGeometry = new THREE.ConeGeometry(1.15, 1, 3, 1, true)
    connectTrunks(trunkGeometry, farTrunkGeometry, 10, 5, true)
    const middleBranch = distantTrunkGeometry.clone()
    const collapsed = middleBranch.getAttribute('position').clone()
    for (let i = 0; i < collapsed.count; i++) collapsed.setXYZ(i, 0, -.5, 0)
    middleBranch.morphAttributes.position = [collapsed]
    const farTrunk = farTrunkGeometry.clone()
    connectTrunks(farTrunk, distantTrunkGeometry, 5, 3, false)
    const byChunk = new Map<string, number[]>()
    trees.forEach((tree, i) => {
        const key = `${Math.floor(tree.x / TREE_CHUNK)},${Math.floor(tree.z / TREE_CHUNK)}`
        if (!byChunk.has(key)) byChunk.set(key, [])
        byChunk.get(key)!.push(i)
    })
    const dummy = new THREE.Object3D(), color = new THREE.Color(), up = new THREE.Vector3(0, 1, 0)
    const start = new THREE.Vector3(), end = new THREE.Vector3(), direction = new THREE.Vector3()
    const where: TreeInstance[][] = []
    const meshes: THREE.InstancedMesh[] = []
    const chunks = [...byChunk.values()].map(members => {
        const trunkMatrices = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 16), 16)
        const branchMatrices = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 5 * 16), 16)
        const crownMatrices = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 16), 16)
        const colors = new THREE.InstancedBufferAttribute(new Float32Array(members.length * 3), 3)
        const box = new THREE.Box3()
        members.forEach((i, local) => {
            const tree = trees[i]!
            dummy.rotation.set(0, i * 1.7, 0)
            dummy.position.set(tree.x, tree.h + 8 * tree.scale, tree.z)
            dummy.scale.set(.85 * tree.scale, 16 * tree.scale, .85 * tree.scale)
            dummy.updateMatrix(); dummy.matrix.toArray(trunkMatrices.array, local * 16)
            box.expandByPoint(start.set(tree.x, tree.h, tree.z))
            for (let j = 0; j < 5; j++) {
                const angle = j * 2.4 + i
                start.set(tree.x, tree.h + (7 + j * 1.2) * tree.scale, tree.z)
                end.set(tree.x + Math.cos(angle) * 5 * tree.scale, tree.h + (16 + j * .6) * tree.scale, tree.z + Math.sin(angle) * 5 * tree.scale)
                direction.copy(end).sub(start)
                dummy.position.copy(start).lerp(end, .5)
                dummy.quaternion.setFromUnitVectors(up, direction.clone().normalize())
                dummy.scale.set(.28 * tree.scale, direction.length(), .28 * tree.scale)
                dummy.updateMatrix(); dummy.matrix.toArray(branchMatrices.array, (local * 5 + j) * 16)
            }
            dummy.rotation.set(0, i * 1.7, 0)
            dummy.position.set(tree.x, tree.h + 19 * tree.scale, tree.z)
            dummy.scale.set(tree.scale, tree.scale * (1 + .15 * Math.sin(i)), tree.scale)
            dummy.updateMatrix(); dummy.matrix.toArray(crownMatrices.array, local * 16)
            foliageColor(color, tree.x, tree.z, i).toArray(colors.array, local * 3)
            expand(box, dummy)
        })
        box.expandByScalar(.1)
        const sphere = box.getBoundingSphere(new THREE.Sphere())
        const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, matrices: THREE.InstancedBufferAttribute, count: number) => {
            const mesh = new THREE.InstancedMesh(geometry, material, count)
            mesh.instanceMatrix = matrices
            mesh.boundingSphere = sphere
            mesh.castShadow = true
            mesh.matrixAutoUpdate = false
            meshes.push(mesh)
            return mesh
        }
        const leavesOf = (crown: ReturnType<typeof broadleafCrown>) => {
            const leaves = instanced(crown.geometry, leafMaterial, crownMatrices, members.length)
            castTreeShadow(leaves, crown.shadowCount)
            leaves.instanceColor = colors
            leaves.receiveShadow = true
            return leaves
        }
        const near = new THREE.Group(), middle = new THREE.Group(), far = new THREE.Group(), distant = new THREE.Group()
        const trunks = instanced(trunkGeometry, kit.surfaces.bark, trunkMatrices, members.length)
        trunks.receiveShadow = true
        const branches = instanced(farTrunkGeometry, kit.surfaces.bark, branchMatrices, members.length * 5)
        branches.castShadow = false
        const leaves = leavesOf(nearCrown)
        near.add(trunks, branches, leaves)
        const middleBranches = instanced(middleBranch, kit.surfaces.bark, branchMatrices, members.length * 5)
        middleBranches.castShadow = false
        middle.add(instanced(farTrunkGeometry, kit.surfaces.bark, trunkMatrices, members.length), middleBranches, leavesOf(middleCrown))
        far.add(instanced(farTrunk, kit.surfaces.bark, trunkMatrices, members.length), leavesOf(farCrown))
        const distantTrunks = instanced(distantTrunkGeometry, kit.surfaces.bark, trunkMatrices, members.length)
        distantTrunks.castShadow = false
        distant.add(distantTrunks, leavesOf(distantCrown))
        const views = [near, middle, far, distant]
        for (const view of views) view.matrixAutoUpdate = false
        // 表示する段階だけをシーンに入れる（入っていない段階は、毎フレームの行列の更新と描画の走査の対象にならない）。
        group.add(near)
        members.forEach((i, local) => {
            where[i] = [[trunks, local], ...Array.from({ length: 5 }, (_, j) => [branches, local * 5 + j] as TreeInstance), [leaves, local]]
        })
        return { views, box, level: 0 }
    })
    const views = treeViews(group, chunks, LOD.broadleaf)
    return { group, samples: chunks[0]?.views ?? [], update: views.update, cull: views.cull, clearOverview: views.clearOverview, locate: (tree: number): TreeInstance[] => where[tree]!, destroy() {
        views.dispose()
        meshes.forEach(mesh => mesh.dispose())
        trunkGeometry.dispose(); farTrunkGeometry.dispose(); distantTrunkGeometry.dispose()
        middleBranch.dispose(); farTrunk.dispose()
        for (const crown of crowns) crown.geometry.dispose()
        leafMaterial.dispose(); leafMap.dispose()
    } }
}

/** 伐採地の切り株: 樹皮の側面と、明るい切り口。 */
export function createStumps(stumps: Tree[], kit: ForestKit) {
    const geometry = new THREE.CylinderGeometry(.82, 1, 1, 9)
    const cut = new THREE.MeshStandardMaterial({ color: 0xb99a6b, roughness: .9 })
    const mesh = new THREE.InstancedMesh(geometry, [kit.surfaces.bark, cut, kit.surfaces.bark], stumps.length)
    const dummy = new THREE.Object3D()
    stumps.forEach((stump, i) => {
        const height = (1.6 + .7 * Math.sin(i * 2.3)) * stump.scale
        dummy.position.set(stump.x, stump.h + height / 2 - .2, stump.z)
        dummy.rotation.set(.08 * Math.sin(i * 1.7), i * 1.3, .08 * Math.cos(i * 1.1))
        dummy.scale.set(1.5 * stump.scale, height, 1.5 * stump.scale)
        dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix)
    })
    mesh.castShadow = mesh.receiveShadow = true
    return { mesh, destroy() { mesh.dispose(); geometry.dispose(); cut.dispose() } }
}

/** オアシスのヤシ: 少し傾いて反った幹と、垂れ下がる羽状の葉。 */
function createPalms(trees: Tree[], kit: ForestKit) {
    const group = new THREE.Group()
    const canvas = document.createElement('canvas')
    canvas.width = 64; canvas.height = 256
    const ctx = canvas.getContext('2d')!
    ctx.strokeStyle = '#6d6a3e'; ctx.lineWidth = 3
    ctx.beginPath(); ctx.moveTo(32, 252); ctx.lineTo(32, 4); ctx.stroke()
    // Leaflets along the midrib, shorter towards the tip.
    for (let i = 0; i < 26; i++) for (const side of [-1, 1]) {
        const y = 246 - i * 9.4, length = 28 * (1 - i / 30)
        ctx.strokeStyle = i % 2 ? '#7f9a4c' : '#6c8a3f'; ctx.lineWidth = 3.2
        ctx.beginPath(); ctx.moveTo(32, y); ctx.quadraticCurveTo(32 + side * length * .6, y - 4, 32 + side * length, y - 12); ctx.stroke()
    }
    const frondMap = new THREE.CanvasTexture(canvas)
    frondMap.colorSpace = THREE.SRGBColorSpace
    frondMap.anisotropy = 4
    const frondMaterial = new THREE.MeshStandardMaterial({ map: frondMap, alphaTest: .3, alphaToCoverage: true, side: THREE.DoubleSide, roughness: .9, color: 0xd7dcb8 })
    const parts: THREE.BufferGeometry[] = []
    for (let i = 0; i < 11; i++) {
        // A frond arches up from the crown and droops towards its tip.
        const geometry = new THREE.PlaneGeometry(5, 13, 1, 8)
        geometry.translate(0, 6.5, 0)
        const position = geometry.getAttribute('position')
        const lift = .5 + .5 * Math.sin(i * 2.7)
        for (let j = 0; j < position.count; j++) {
            const t = position.getY(j) / 13
            position.setXYZ(j, position.getX(j) * (1 - t * .5), (lift * 1.5 + 1.5) * t * 4 - t * t * 9, t * 12)
        }
        geometry.rotateY(i * 2.399963)
        geometry.computeVertexNormals()
        parts.push(geometry)
    }
    const crownGeometry = mergeGeometries(parts)!
    parts.forEach(g => g.dispose())
    const SEGMENTS = 5
    const trunkGeometry = new THREE.CylinderGeometry(.7, .85, 1, 10)
    const trunkMaterial = kit.surfaces.bark.clone()
    trunkMaterial.color.set(0x8a7559)
    const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, trees.length * SEGMENTS)
    const crowns = new THREE.InstancedMesh(crownGeometry, frondMaterial, trees.length)
    const dummy = new THREE.Object3D(), color = new THREE.Color(), up = new THREE.Vector3(0, 1, 0)
    const start = new THREE.Vector3(), end = new THREE.Vector3(), direction = new THREE.Vector3()
    trees.forEach((tree, i) => {
        const lean = i * 2.3, leanX = Math.cos(lean), leanZ = Math.sin(lean)
        const height = 22 * tree.scale, bend = (2 + 2 * (.5 + .5 * Math.sin(i * 1.9))) * tree.scale
        start.set(tree.x, tree.h - .5, tree.z)
        for (let k = 0; k < SEGMENTS; k++) {
            const t = (k + 1) / SEGMENTS
            end.set(tree.x + leanX * bend * t * t * 2, tree.h + height * t, tree.z + leanZ * bend * t * t * 2)
            direction.subVectors(end, start)
            dummy.position.copy(start).lerp(end, .5)
            dummy.quaternion.setFromUnitVectors(up, direction.clone().normalize())
            const taper = 1 - t * .35
            dummy.scale.set(taper * tree.scale, direction.length() + .3, taper * tree.scale)
            dummy.updateMatrix(); trunks.setMatrixAt(i * SEGMENTS + k, dummy.matrix)
            start.copy(end)
        }
        dummy.quaternion.identity()
        dummy.rotation.set(0, i * 1.3, 0)
        dummy.position.copy(end)
        dummy.scale.setScalar(tree.scale)
        dummy.updateMatrix(); crowns.setMatrixAt(i, dummy.matrix)
        crowns.setColorAt(i, color.setHSL(.2 + .02 * Math.sin(i), .25, .55 + .08 * Math.sin(i * 2.8)))
    })
    trunks.castShadow = crowns.castShadow = true
    crowns.receiveShadow = true
    group.add(trunks, crowns)
    return { group, parts: [[trunks, SEGMENTS], [crowns, 1]] satisfies TreePart[], destroy() {
        trunks.dispose(); crowns.dispose()
        trunkGeometry.dispose(); crownGeometry.dispose(); frondMaterial.dispose(); frondMap.dispose(); trunkMaterial.dispose()
    } }
}

/** 葉の落ちた枯れ木: ねじれた幹から、枝が上と外へ伸び、枝先がさらに分かれる。 */
/** 枯れ木の梢の高さ（木の大きさ1のとき）。小枝の先までの高さで、雪が梢から下りてくる範囲になる。 */
const DEAD_TREE_CROWN = 24

function createDeadTrees(trees: Tree[], kit: ForestKit, barkColor: number) {
    const group = new THREE.Group()
    const BRANCHES = 6, TWIGS = 2
    const material = kit.surfaces.bark.clone()
    material.color.set(barkColor)
    applyBranchSnow(material)
    const byChunk = new Map<string, number[]>()
    trees.forEach(({ x, z }, i) => {
        const key = Math.floor(x / 1024) + ',' + Math.floor(z / 1024)
        if (!byChunk.has(key)) byChunk.set(key, [])
        byChunk.get(key)!.push(i)
    })
    const where: TreeInstance[][] = []
    const dummy = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0), direction = new THREE.Vector3()
    const chunks = [...byChunk.values()].map(members => {
        // 幹と太枝を先頭、小枝を後ろに詰める。遠景は先頭だけを描き、伐採の行列は共有する。
        const mainCount = members.length * (2 + BRANCHES)
        const count = mainCount + members.length * BRANCHES * TWIGS
        const place = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2)
        const near = new THREE.CylinderGeometry(.5, 1, 1, 8)
        const far = new THREE.CylinderGeometry(.5, 1, 1, 4)
        near.setAttribute('snowPlace', place)
        far.setAttribute('snowPlace', place)
        const mesh = new THREE.InstancedMesh(near, material, count)
        mesh.castShadow = mesh.receiveShadow = true
        mesh.matrixAutoUpdate = false
        members.forEach((i, local) => {
            const tree = trees[i]!
            const offset = local * (2 + BRANCHES)
            const instances: TreeInstance[] = []
            where[i] = instances
            const limb = (index: number, start: THREE.Vector3, end: THREE.Vector3, width: number) => {
                place.setXY(index, ((start.y + end.y) / 2 - tree.h) / (DEAD_TREE_CROWN * tree.scale), tree.h)
                direction.subVectors(end, start)
                dummy.position.copy(start).lerp(end, .5)
                dummy.scale.set(width, direction.length(), width)
                dummy.quaternion.setFromUnitVectors(up, direction.normalize())
                dummy.updateMatrix()
                mesh.setMatrixAt(index, dummy.matrix)
                instances.push([mesh, index])
            }
            const s = tree.scale, wobble = i * 1.7
            const base = new THREE.Vector3(tree.x, tree.h - .5, tree.z)
            const middle = new THREE.Vector3(tree.x + Math.cos(wobble) * 1.2 * s, tree.h + 8 * s, tree.z + Math.sin(wobble) * 1.2 * s)
            const top = new THREE.Vector3(tree.x - Math.cos(wobble) * .8 * s, tree.h + 16 * s, tree.z - Math.sin(wobble) * .8 * s)
            limb(offset, base, middle, 1 * s)
            limb(offset + 1, middle, top, .6 * s)
            for (let j = 0; j < BRANCHES; j++) {
                const angle = j * 2.4 + i, rise = j / (BRANCHES - 1)
                const start = middle.clone().lerp(top, .1 + rise * .85)
                const length = (7 - rise * 3) * s
                const end = start.clone().add(new THREE.Vector3(Math.cos(angle) * length, length * (.55 + .3 * Math.sin(i + j)), Math.sin(angle) * length))
                limb(offset + 2 + j, start, end, .3 * s)
                for (let k = 0; k < TWIGS; k++) {
                    const twigAngle = angle + (k ? .8 : -.8)
                    const twigEnd = end.clone().add(new THREE.Vector3(Math.cos(twigAngle) * 2.6 * s, 2.2 * s, Math.sin(twigAngle) * 2.6 * s))
                    limb(mainCount + (local * BRANCHES + j) * TWIGS + k, end, twigEnd, .14 * s)
                }
            }
        })
        mesh.computeBoundingBox()
        const box = mesh.boundingBox!
        mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
        group.add(mesh)
        return { mesh, box, near, far, mainCount, count }
    })
    return {
        group, locate: (tree: number) => where[tree]!,
        update(camera: THREE.Vector3, scale: number) {
            for (const { mesh, box, near, far, mainCount, count } of chunks) {
                const detailed = detailLevel(LOD.dead, box.distanceToPoint(camera), mesh.geometry === near ? 0 : 1, scale) === 0
                mesh.geometry = detailed ? near : far
                mesh.count = detailed ? count : mainCount
            }
        },
        destroy() {
            for (const { mesh, near, far } of chunks) { mesh.dispose(); near.dispose(); far.dispose() }
            material.dispose()
        },
    }
}
