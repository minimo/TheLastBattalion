import * as THREE from 'three'
import { rigs, types as TYPES, type TroopRig } from './troopRig'
import type { Army, Arrow, Soldier, SpentArrow } from '../../types/game'
import {
    createArrowGeometry,
    createArrowTrailGeometry,
    createBannerGeometry,
    createMonsterBannerGeometry,
} from './unitModels'
import { createTroopRenderer } from './troopRenderer'
import { launchSocket } from './troopMotion'
import { releaseArrow } from './archery'
import type { loadGuard } from './guardModel'
import { InstanceBuffer } from './instanceBuffer'
import { createArmyVisibility, type ArmyView } from './armyVisibility'
import { createUnitMaterial } from './unitMaterial'
import { isMounted } from '../../game/terrain'

type SurfaceHeight = (x: number, y: number) => number

const ARMIES: Army[] = ['player', 'cpu']
/** 中隊長の幟の大きさ（小隊長の幟に対する倍率）。 */
export const COMPANY_BANNER_SCALE = 1.4

export interface ArmyRenderStats {
    unitLods: number[]
    guardLods: number[]
    guardChanged: boolean
    detailedGuards: number
    mediumGuards: number
    dirtyPoseBytes: number
    totalSoldiers: number
    renderedSoldiers: number
    culledSoldiers: number
    shadowSoldiers: number
    shadowOnlySoldiers: number
    shadowChanged: boolean
    shadowTriangles: number
    cells: number
    matrixCompositions: number
    matrixWrites: number
    dirtyMatrixBytes: number
    updateMs: number
}

/** 兵士の可視判定後、陣営・兵種・影の有無・部位ごとに一括描画する。 */
/** 視界の外のものを描かないための判定。 */
export interface ArmyFog {
    soldier(soldier: Soldier): boolean
    at(x: number, y: number): boolean
}

/** 水に入った兵を沈める深さ（背丈に対する割合）。歩兵は腰、騎兵は馬の腹まで。 */
const WADE_DEPTH = { foot: 0.42, mounted: 0.3 }
/** 足元がこの高さ以下なら水面に立っている（橋の上・岸は沈めない）。 */
const WADE_SURFACE = 0.05

export function createArmyRenderer(scene: THREE.Scene, guardLoader?: typeof loadGuard) {
    const group = new THREE.Group()
    group.name = 'army'
    scene.add(group)
    const { material, disposeTextures } = createUnitMaterial()
    const visibility = createArmyVisibility()
    const units = createTroopRenderer(group, guardLoader, material)
    const stats: ArmyRenderStats = {
        unitLods: [0, 0, 0, 0, 0],
        guardLods: [0, 0, 0, 0, 0],
        guardChanged: false,
        detailedGuards: 0,
        mediumGuards: 0,
        dirtyPoseBytes: 0,
        totalSoldiers: 0,
        renderedSoldiers: 0,
        culledSoldiers: 0,
        shadowSoldiers: 0,
        shadowOnlySoldiers: 0,
        shadowChanged: false,
        shadowTriangles: 0,
        cells: 0,
        matrixCompositions: 0,
        matrixWrites: 0,
        dirtyMatrixBytes: 0,
        updateMs: 0,
    }
    const buffer = (geometry: THREE.BufferGeometry, mat: THREE.Material, shadow: boolean, order = 0) =>
        new InstanceBuffer(group, geometry, mat, shadow, order)
    const arrowGeometry = createArrowGeometry(),
        trailGeometry = createArrowTrailGeometry()
    const trailMaterial = new THREE.MeshBasicMaterial({
        color: 0xfffbea,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
    })
    const flying = buffer(arrowGeometry, material, true)
    const trails = buffer(trailGeometry, trailMaterial, false, 4)
    const stuck = buffer(arrowGeometry, material, false)
    const bannerGeometries = { player: createBannerGeometry(), cpu: createMonsterBannerGeometry() }
    const banners = Object.fromEntries(
        ARMIES.map((army) => [
            army,
            {
                near: buffer(bannerGeometries[army], material, true),
                far: buffer(bannerGeometries[army], material, false),
                nearCount: 0,
                farCount: 0,
            },
        ]),
    ) as Record<Army, { near: InstanceBuffer; far: InstanceBuffer; nearCount: number; farCount: number }>
    const bannerRadius = Math.max(
        ...ARMIES.map((army) => {
            const geometry = bannerGeometries[army]
            geometry.computeBoundingSphere()
            return geometry.boundingSphere!.center.length() + geometry.boundingSphere!.radius
        }),
    )
    // Includes attachment offset, company-leader scale, sway, and the largest unit scale.
    const leaderRadius =
        (14 + bannerRadius * COMPANY_BANNER_SCALE) *
        Math.max(...ARMIES.flatMap((army) => TYPES.map((type) => rigs[army][type].height / (isMounted(type) ? 24 : 17))))
    const bannerLocal = new THREE.Matrix4(),
        bannerSway = new THREE.Matrix4(),
        bannerEuler = new THREE.Euler()
    const bannerScale = new THREE.Matrix4().makeScale(COMPANY_BANNER_SCALE, COMPANY_BANNER_SCALE, COMPANY_BANNER_SCALE)
    const ringGeometry = new THREE.RingGeometry(2.6, 3.4, 20)
    ringGeometry.rotateX(-Math.PI / 2)
    const ringMaterial = new THREE.MeshBasicMaterial({
        color: 0xfff1c2,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        side: THREE.DoubleSide,
    })
    const rings = buffer(ringGeometry, ringMaterial, false, 5)
    const ringMatrix = new THREE.Matrix4()
    interface Pose {
        base: THREE.Matrix4
        x: number
        y: number
        z: number
        heading: number
        scale: number
        baseRevision: number
        banner?: {
            baseRevision: number
            sway: number
            bob: number
            company: boolean
            revision: number
            matrix: THREE.Matrix4
        }
    }
    // Object identity also handles a new battle reusing soldier IDs. Removed soldiers can be collected.
    const poses = new WeakMap<Soldier, Pose>()
    const write = (target: InstanceBuffer, index: number, matrix: ArrayLike<number>, offset = 0) => {
        if (target.write(index, matrix, offset)) stats.matrixWrites++
    }
    const finish = (target: InstanceBuffer, count: number) => {
        const countChanged = target.mesh.count !== count
        const bytes = target.finish(count)
        stats.dirtyMatrixBytes += bytes
        if (target.mesh.castShadow && (countChanged || bytes > 0)) stats.shadowChanged = true
    }
    // Store indices and final (including wading) heights, not references to soldiers.
    const shadowTail: number[] = []
    const launches = new WeakMap<Arrow, ReturnType<typeof launchSocket>>()
    const out = new THREE.Matrix4()
    const position = new THREE.Vector3(),
        scale = new THREE.Vector3(),
        quaternion = new THREE.Quaternion(),
        euler = new THREE.Euler(0, 0, 0, 'YXZ')
    const from = new THREE.Vector3(),
        to = new THREE.Vector3(),
        tangent = new THREE.Vector3(),
        up = new THREE.Vector3(0, 1, 0),
        trailScale = new THREE.Matrix4()

    return {
        group,
        stats,
        update(
            soldiers: Soldier[],
            arrows: Arrow[],
            spentArrows: SpentArrow[],
            heightAt: SurfaceHeight,
            time: number,
            battleTime: number,
            selectedSquadIds: ReadonlySet<number>,
            leaderIds: ReadonlySet<number>,
            companyLeaderIds: ReadonlySet<number> = new Set(),
            view?: ArmyView,
            fog?: ArmyFog,
            wadeAt?: (x: number, y: number) => number,
        ) {
            const started = performance.now()
            stats.totalSoldiers = soldiers.length
            stats.renderedSoldiers = stats.culledSoldiers = stats.shadowSoldiers = 0
            stats.matrixCompositions = stats.matrixWrites = stats.dirtyMatrixBytes = 0
            const radiusOf = (s: Soldier) =>
                Math.max(rigs[s.owner][s.type].radius, leaderIds.has(s.id) && s.state !== 'dead' ? leaderRadius : 0)
            visibility.prepare(soldiers, heightAt, battleTime, radiusOf, view)
            units.select(soldiers, visibility, view, fog?.soldier)
            stats.guardLods.fill(0)
            stats.cells = visibility.cellCount
            stats.unitLods.fill(0)
            for (const army of ARMIES) banners[army].nearCount = banners[army].farCount = 0
            shadowTail.length = 0
            const submit = (s: Soldier, model: TroopRig, y: number, cast: boolean, shadowOnly = false) => {
                const level = units.write(s, y, battleTime, heightAt, visibility, cast, shadowOnly, model)
                stats.unitLods[level] = stats.unitLods[level]! + 1
                if (model.id === -1) stats.guardLods[level] = stats.guardLods[level]! + 1
            }
            let ringCount = 0
            for (let soldierIndex = 0; soldierIndex < soldiers.length; soldierIndex++) {
                const s = soldiers[soldierIndex]!
                const model = rigs[s.owner][s.type]
                if (fog && !fog.soldier(s)) {
                    stats.culledSoldiers++
                    continue
                }
                const classification = visibility.classify(s, soldierIndex, model.height)
                if (!classification) {
                    stats.culledSoldiers++
                    continue
                }
                stats.renderedSoldiers++
                const shadow = classification >= 2
                if (shadow) stats.shadowSoldiers++
                const dead = s.state === 'dead'
                const ground = visibility.ground(soldierIndex)
                // 川や沼を歩くときは水に沈める: 歩兵は腰まで、騎兵は馬の腹まで。足元が水面の高さのときだけ調べる。
                const mounted = isMounted(s.type)
                const wade =
                    wadeAt && ground <= WADE_SURFACE
                        ? wadeAt(s.x, s.y) * model.height * (mounted ? WADE_DEPTH.mounted : WADE_DEPTH.foot)
                        : 0
                const y = visibility.baseY(soldierIndex) - wade
                if (selectedSquadIds.has(s.squadId) && !dead) {
                    const size = mounted ? 1.5 : 1
                    ringMatrix.makeScale(size, 1, size).setPosition(s.x, ground + 0.6, s.y)
                    write(rings, ringCount++, ringMatrix.elements)
                }
                if (classification === 3) shadowTail.push(soldierIndex, y)
                else submit(s, model, y, shadow)
                if (dead || !leaderIds.has(s.id)) continue
                const size = model.height / (mounted ? 24 : 17)
                let pose = poses.get(s)
                if (!pose) {
                    pose = { base: new THREE.Matrix4(), baseRevision: 0, x: NaN, y: NaN, z: NaN, heading: NaN, scale: NaN }
                    poses.set(s, pose)
                }
                if (pose.x !== s.x || pose.y !== y || pose.z !== s.y || pose.heading !== s.heading || pose.scale !== size) {
                    position.set(s.x, y, s.y)
                    quaternion.setFromEuler(euler.set(0, s.heading, 0))
                    pose.base.compose(position, quaternion, scale.setScalar(size))
                    pose.x = s.x
                    pose.y = y
                    pose.z = s.y
                    pose.heading = s.heading
                    pose.scale = size
                    pose.baseRevision++
                    stats.matrixCompositions++
                }
                const phase = s.gait * (mounted ? 0.42 : 1) + s.id * 2.4
                const bob = s.moving ? 0.15 * Math.cos(phase * 2) : 0
                {
                    const sway = s.moving ? Math.sin(phase * 0.5) * 0.07 : Math.sin(time * 1.4 + s.id) * 0.035
                    const company = companyLeaderIds.has(s.id)
                    const cached = (pose.banner ??= {
                        baseRevision: -1,
                        sway: NaN,
                        bob: NaN,
                        company,
                        revision: 0,
                        matrix: new THREE.Matrix4(),
                    })
                    if (
                        cached.baseRevision !== pose.baseRevision ||
                        cached.sway !== sway ||
                        cached.bob !== bob ||
                        cached.company !== company
                    ) {
                        bannerSway.makeRotationFromEuler(bannerEuler.set(sway * 0.4, 0, sway))
                        bannerLocal
                            .makeTranslation(0, (mounted ? 12.5 : 7.6) + bob, mounted ? -1.6 : -1.7)
                            .multiply(bannerSway)
                        if (company) bannerLocal.multiply(bannerScale)
                        cached.matrix.multiplyMatrices(pose.base, bannerLocal)
                        cached.baseRevision = pose.baseRevision
                        cached.sway = sway
                        cached.bob = bob
                        cached.company = company
                        cached.revision++
                        stats.matrixCompositions++
                    }
                    const banner = banners[s.owner]
                    if (
                        (shadow ? banner.near : banner.far).writeCached(
                            shadow ? banner.nearCount++ : banner.farCount++,
                            cached,
                            cached.revision,
                            cached.matrix.elements,
                        )
                    )
                        stats.matrixWrites++
                }
            }
            // Stable partition across all batches, without another draw or pose upload.
            stats.shadowOnlySoldiers = shadowTail.length / 2
            for (let i = 0; i < shadowTail.length; i += 2) {
                const s = soldiers[shadowTail[i]!]!
                submit(s, rigs[s.owner][s.type], shadowTail[i + 1]!, true, true)
            }
            const poseUpload = units.finish()
            stats.detailedGuards = stats.guardLods[0]!
            stats.mediumGuards = stats.guardLods[1]!
            stats.shadowChanged = poseUpload.shadowChanged
            stats.shadowTriangles = poseUpload.shadowTriangles
            stats.dirtyPoseBytes = poseUpload.bytes
            stats.guardChanged = poseUpload.changed || poseUpload.bytes > 0
            finish(rings, ringCount)
            for (const army of ARMIES) {
                finish(banners[army].near, banners[army].nearCount)
                finish(banners[army].far, banners[army].farCount)
            }
            // 飛んでいる矢: 放物線上の位置に置き、向きを軌道の接線に合わせる。視界の外の矢は描かない。
            let flyingCount = 0
            for (let i = 0; i < arrows.length; i++) {
                const arrow = arrows[i]!
                const t = Math.min(1, arrow.time / arrow.duration)
                const dx = arrow.toX - arrow.fromX,
                    dy = arrow.toY - arrow.fromY
                if (fog && !fog.at(arrow.fromX + dx * t, arrow.fromY + dy * t)) continue
                const startZ = heightAt(arrow.fromX, arrow.fromY) + arrow.fromZ,
                    endZ = heightAt(arrow.toX, arrow.toY) + 3
                from.set(
                    arrow.fromX + dx * t,
                    startZ + (endZ - startZ) * t + arrow.peak * 4 * t * (1 - t),
                    arrow.fromY + dy * t,
                )
                tangent.set(dx, endZ - startZ + arrow.peak * 4 * (1 - 2 * t), dy).normalize()
                const shot = t < 0.25 ? arrow.release : undefined
                if (shot) {
                    let socket = launches.get(arrow)
                    if (!socket) {
                        const rig = rigs[arrow.owner].archer
                        const ground = heightAt(shot.x, shot.y)
                        const depth =
                            wadeAt && ground <= WADE_SURFACE ? wadeAt(shot.x, shot.y) * rig.height * WADE_DEPTH.foot : 0
                        socket = launchSocket(rig, shot, ground + 0.025 - depth - units.bowDrop(shot.id))
                        launches.set(arrow, socket)
                    }
                    releaseArrow(socket, arrow, t, startZ, from, tangent, scale)
                }
                // Matrix4.lookAt orients +Z toward the eye argument.
                to.copy(from).add(tangent)
                out.lookAt(to, from, up).setPosition(from)
                if (shot) out.scale(scale)
                write(flying, flyingCount, out.elements)
                // 軌跡は放った直後と着弾直前で短くする。
                const trail = 9 * Math.min(1, t * 6, (1 - t) * 6 + 0.3)
                out.multiply(trailScale.makeScale(1, 1, Math.max(0.01, trail)))
                write(trails, flyingCount++, out.elements)
            }
            finish(flying, flyingCount)
            finish(trails, flyingCount)
            // 地面に刺さった矢: 矢じりを少し埋め、消える前にゆっくり沈める。
            let stuckCount = 0
            for (let i = 0; i < spentArrows.length; i++) {
                const spent = spentArrows[i]!
                if (fog && !fog.at(spent.x, spent.y)) continue
                const age = battleTime - spent.time
                tangent.set(
                    Math.sin(spent.yaw) * Math.cos(spent.pitch),
                    -Math.sin(spent.pitch),
                    Math.cos(spent.yaw) * Math.cos(spent.pitch),
                )
                from.set(spent.x, heightAt(spent.x, spent.y) - Math.max(0, age - 1.8) * 4, spent.y).addScaledVector(
                    tangent,
                    -1.9,
                )
                to.copy(from).add(tangent)
                out.lookAt(to, from, up).setPosition(from)
                write(stuck, stuckCount++, out.elements)
            }
            finish(stuck, stuckCount)
            stats.updateMs = performance.now() - started
        },
        destroy() {
            units.destroy()
            flying.dispose()
            trails.dispose()
            stuck.dispose()
            arrowGeometry.dispose()
            trailGeometry.dispose()
            trailMaterial.dispose()
            rings.dispose()
            ringGeometry.dispose()
            ringMaterial.dispose()
            for (const army of ARMIES) {
                banners[army].near.dispose()
                banners[army].far.dispose()
                bannerGeometries[army].dispose()
            }
            material.dispose()
            disposeTextures()
            group.removeFromParent()
        },
    }
}
export type ArmyRenderer = ReturnType<typeof createArmyRenderer>
