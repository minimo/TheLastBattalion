import * as THREE from 'three'
import { createBridgeBatches } from './bridgeBatches'
import { createForest, createStumps } from './forest'
import { TILE, TILE_PX } from '../../game/constants'
import type { Fort } from '../../types/game'
import { BRIDGE_HEIGHT } from './heightfield'
import { createLandscape, LANDSCAPE_RADIUS, TERRAIN_CENTER } from './landscape'
import { createWaterMaterial } from './terrainSurface'
import type { TerrainLayout } from './terrainLayout'
import { createTerrainMeshes } from './terrainMesh'
import { forestTrail, trailOffset, TREE_CLEARANCE } from './forestFloor'
import { createScenery } from './scenery'
import type { ModelKit } from './models'
import { createFortGroundSampler, fortFootprint, gridToLocal, inForestClearing, localToWorld } from '../../game/fortLayout'
import { getPlayableLandscape, getTerrainTile, PLAYABLE_MAX, PLAYABLE_MIN } from '../../game/playableArea'
import { CASTLE_DEPTH, CASTLE_WIDTH, castleCellAt, castleRadiusAt } from '../../game/castleLayout'
import { mapTypeOf } from '../../game/mapType'
import { MAP_THEME } from './mapTheme'
import { marshCell, marshFor } from '../../game/marsh'
import { createReeds } from './reeds'

/** 遠景の木の大きさの倍率（本数を減らした分、樹冠を広げる）。 */
const DISTANT_TREE_SCALE = 1.3

export function createWorld(grid: number[][], forts: Fort[], kit: ModelKit, layout?: TerrainLayout) {
    const mapType = mapTypeOf(grid), theme = MAP_THEME[mapType]
    const source = grid
    grid = grid.map(row => Array.from(row))
    const group = new THREE.Group()
    // 戦闘と描画は同じ標高を読み、砦の整地だけを描画側で重ねる。
    const coreField = getPlayableLandscape(source).field
    const marsh = marshFor(source, mapType)
    const camps = forts.filter(fort => fort.kind === 'camp'), castles = forts.filter(fort => fort.kind === 'castle')
    const foundations = camps.map(fort => fortFootprint(fort))
    // 砦の敷地（キャンプは平地、城は岩山）。戦場の内外で地形の高さを置き換えるので、砦が戦場の内側にあっても平らに建つ。
    const shape = forts.length ? createFortGroundSampler(forts) : undefined
    const inCastle = (x: number, y: number) => castles.some(fort => {
        const { lx, ly } = gridToLocal(fort, x / TILE_PX, y / TILE_PX)
        return castleRadiusAt(lx, ly) < 1.25
    })
    // 砦の敷地と正門前、城の周りには木・岩・草を置かない。
    const reserved = (x: number, y: number) => inCastle(x, y) || foundations.some(f => x > f.minX - 14 && x < f.maxX + 14 && y > f.minY - 14 && y < f.maxY + 14)
    const landscape = createLandscape(grid, coreField, [], shape)
    const center = mapType === 'forest' ? forestTrail(camps, landscape.heightAt) : undefined
    const trail = center && trailOffset(center)
    const terrainMeshes = createTerrainMeshes(coreField, landscape, kit.surfaces.ground, theme.ground, trail, layout)
    const field = { ...coreField, heightAt: terrainMeshes.heightAt,
        surfaceAt: (x: number, y: number) => landscape.inside(x, y) ? landscape.surfaceAt(x, y) : Math.max(0, terrainMeshes.heightAt(x, y)),
    }
    const { terrain, surroundings } = terrainMeshes
    group.add(terrain, surroundings)
    const scenery = createScenery(grid, reserved, landscape, field.heightAt, theme, trail)
    group.add(scenery.group)

    const trees: { x: number; z: number; h: number; scale: number }[] = []
    const bridges = createBridgeBatches(kit)
    group.add(bridges.group)
    for (let j = 0; j < grid.length; j++) for (let i = 0; i < grid[j]!.length; i++) {
        const t = grid[j]![i]!, x = i * TILE_PX, z = j * TILE_PX
        if (t === TILE.BRIDGE) {
            const bridge = new THREE.Group()
            bridge.position.set(x, 0, z)
            // Match the crossing direction used by the original map renderer.
            const riverX = grid[j]?.[i - 1] === TILE.WATER || grid[j]?.[i + 1] === TILE.WATER
            if (!riverX) bridge.rotation.y = Math.PI / 2
            kit.part(bridge, kit.rounded, kit.surfaces.wood, 0, BRIDGE_HEIGHT - 1, 0, 15, 2, 16)
            for (let k = -6; k <= 6; k += 3) kit.part(bridge, kit.rounded, kit.surfaces.wood, 0, BRIDGE_HEIGHT + .15, k, 14, .3, 2.5)
            // 幅の広い橋（隣の列も橋）では、列の間に欄干を立てない。
            const railed = (side: number) => (riverX ? grid[j]?.[i + side] : grid[j - side]?.[i]) !== TILE.BRIDGE
            for (const side of [-1, 1]) {
                if (!railed(side)) continue
                kit.part(bridge, kit.rounded, kit.surfaces.wood, side * 7, 7, 0, .8, 1, 16)
                for (const end of [-6, 6]) kit.part(bridge, kit.rounded, kit.surfaces.wood, side * 7, 2, end, 1.2, 11, 1.2)
            }
            for (const side of [-1, 1]) for (let k = -6; k <= 6; k += 3) {
                if (!railed(side)) continue
                kit.part(bridge, kit.cylinder, 0x454746, side * 5.8, BRIDGE_HEIGHT + .33, k, .14, .1, .14)
            }
            // Deck extensions form approaches at the two land-facing ends.
            for (const end of [-1, 1]) {
                const gx = riverX ? i : i + end, gy = riverX ? j + end : j
                const neighbor = grid[gy]?.[gx]
                if (neighbor !== undefined && neighbor !== TILE.BRIDGE && neighbor !== TILE.WATER) {
                    const bankHeight = field.heightAt(gx * TILE_PX, gy * TILE_PX)
                    const ramp = kit.part(bridge, kit.rounded, kit.surfaces.wood, 0, (BRIDGE_HEIGHT + bankHeight) / 2 - .5, end * 12, 14, 1, Math.hypot(8, bankHeight - BRIDGE_HEIGHT))
                    ramp.rotation.x = -end * Math.atan2(bankHeight - BRIDGE_HEIGHT, 8)
                    // Align the top face exactly with the shared walking surface.
                    ramp.position.y = (BRIDGE_HEIGHT + bankHeight) / 2 - .5 * Math.cos(ramp.rotation.x)
                    ramp.position.z = end * 12 - .5 * Math.sin(ramp.rotation.x)
                }
            }
            bridges.add(bridge)
        }
        // 湿地では、沼になったマスに木を立てない。
        if (mapType !== 'forest' && (t === TILE.WOOD || t >= 31 && t <= 41) && !reserved(x, z) && !(marsh && marshCell(marsh, x, z))) {
            // 部隊の動けない遠景は近くで見ることがないので、1マスに1本だけ立て、木を大きくして茂り方を保つ（遠景は広く、木の数が描画の重さに効く）。
            const distant = x < PLAYABLE_MIN || x > PLAYABLE_MAX || z < PLAYABLE_MIN || z > PLAYABLE_MAX
            // 枯れ木はまばらに立つ。
            const count = theme.trees.style === 'dead' ? (Math.sin(i * 12.9898 + j * 78.233) * 43758.5453 % 1 + 1) % 1 < .45 ? 1 : 0
                : distant ? 1 : t >= 34 ? 3 : 2
            const size = distant && theme.trees.style !== 'dead' ? DISTANT_TREE_SCALE : 1
            for (let k = 0; k < count; k++) {
                const tx = x + Math.sin(i * 17 + j * 31 + k * 11) * 5
                const tz = z + Math.cos(i * 13 + j * 7 + k * 19) * 5
                trees.push({ x: tx, z: tz, h: field.heightAt(tx, tz), scale: (.7 + .35 * (1 + Math.sin(i * 3 + j + k))) * size })
            }
        }
    }
    bridges.finish()
    // 森林では林道を空け、陣地の周りの伐採地には切り株を残す。
    const stumps: typeof trees = []
    if (mapType === 'forest') for (let j = 0; j < grid.length; j++) for (let i = 0; i < grid.length; i++) {
        const t = getTerrainTile(source, i, j)
        const tx = i * TILE_PX + Math.sin(i * 17 + j * 31) * 5
        const tz = j * TILE_PX + Math.cos(i * 13 + j * 7) * 5
        if (reserved(tx, tz) || (trail && Math.abs(trail(tx, tz)) < TREE_CLEARANCE)) continue
        // 部隊の動けない遠景は1マスおきに立て、木を大きくして茂り方を保つ。
        const distant = tx < PLAYABLE_MIN || tx > PLAYABLE_MAX || tz < PLAYABLE_MIN || tz > PLAYABLE_MAX
        if (t >= 31 && t <= 41) { if (!distant || (i + j) % 2 === 0) trees.push({ x: tx, z: tz, h: field.heightAt(tx, tz), scale: (.85 + .25 * (1 + Math.sin(i * 3 + j))) * (distant ? DISTANT_TREE_SCALE : 1) }) }
        else if (forts.some(fort => inForestClearing(fort, i, j)) && (Math.sin(i * 12.9898 + j * 78.233) * 43758.5453 % 1 + 1) % 1 < .3) {
            stumps.push({ x: tx, z: tz, h: field.heightAt(tx, tz), scale: .8 + .25 * (1 + Math.sin(i * 5 + j * 3)) })
        }
    }
    const stumpMesh = createStumps(stumps, kit)
    group.add(stumpMesh.mesh)
    // 湿地の葦原。
    const reeds = marsh ? createReeds(source, field.heightAt, reserved, 0xe6e2c6) : undefined
    if (reeds) group.add(reeds.mesh)
    // 城の裏手の斜面の林（本陣の棟が建つ頂の裏手には植えない）。
    for (const fort of castles) for (let lx = 0; lx < CASTLE_DEPTH; lx++) for (let ly = 0; ly < CASTLE_WIDTH; ly++) {
        if (castleCellAt(lx, ly) !== 'grove' || castleRadiusAt(lx, ly) < .5 || Math.sin(lx * 12.9898 + ly * 78.233) * 43758.5453 % 1 > .1) continue
        const p = localToWorld(fort, lx + Math.sin(lx * 7.1 + ly) * .3, ly + Math.cos(ly * 5.3 + lx) * .3)
        trees.push({ x: p.x, z: p.y, h: field.heightAt(p.x, p.y) - 1, scale: .6 + .25 * (1 + Math.sin(lx * 3 + ly)) })
    }
    const stands = [...trees, ...scenery.trees]
    terrainMeshes.forestFloor(stands)
    const forest = createForest(stands, kit, theme.trees)
    group.add(forest.group)
    // The terrain itself shapes the shoreline; no square water-tile silhouettes.
    const waterGeometry = new THREE.PlaneGeometry(LANDSCAPE_RADIUS * 2, LANDSCAPE_RADIUS * 2)
    waterGeometry.rotateX(-Math.PI / 2)
    waterGeometry.translate(TERRAIN_CENTER, 0, TERRAIN_CENTER)
    const { material: waterMaterial, update } = createWaterMaterial(theme.water, kit.surfaces.detail)
    const water = new THREE.Mesh(waterGeometry, waterMaterial)
    group.add(water)
    const lastCamera = new THREE.Vector3(Infinity, 0, 0)
    let lastScale = 0, lastDensity = 0
    return { group, field, mapType, theme, treeSamples: forest.samples, pickables: [terrain, surroundings, water, bridges.group], fellTrees: forest.fell, regrowTrees: forest.regrow, cullTrees: forest.cull,
        updateDetail(camera: THREE.Vector3, scale: number, density: number) {
            // 画質変更・リサイズ時は、静止中でも区画の詳細度を更新する。
            if (scale === lastScale && density === lastDensity && lastCamera.distanceToSquared(camera) < 64) return false
            lastCamera.copy(camera)
            lastScale = scale; lastDensity = density
            forest.update(camera, scale); terrainMeshes.update(camera, scale)
            bridges.update(camera, scale); scenery.update(camera, scale, density)
            return true
        },
        update,
        destroy() {
            terrainMeshes.destroy(); scenery.destroy(); bridges.destroy(); waterGeometry.dispose(); waterMaterial.dispose()
            forest.destroy(); stumpMesh.destroy(); reeds?.destroy()
            group.removeFromParent()
        },
    }
}
