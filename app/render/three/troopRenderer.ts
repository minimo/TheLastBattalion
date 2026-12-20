import * as THREE from 'three'
import type { Soldier } from '../../types/game'
import type { ArmyView, createArmyVisibility } from './armyVisibility'
import { rigs, type TroopRig } from './troopRig'
import { buildTroop } from './troopMesh'
import { TroopMotion, troopPoses } from './troopMotion'
import { animate, createGuardCore, loadGuard, type GuardRange } from './guardModel'
import { GuardMotion, GUARD_LOD } from './guard'
type Surface = (x: number, z: number) => number
type Visibility = ReturnType<typeof createArmyVisibility>
type Model = Awaited<ReturnType<typeof loadGuard>>

const names = ['guard', 'guard:medium', 'guard:field', 'guard:line', 'guard:far']

// Each instance needs just two vec4s (position, heading and pose). Unlike
// per-part transforms the layout stays the same throughout the zoom range.
function createBatch(
    group: THREE.Group,
    source: THREE.BufferGeometry,
    material: THREE.Material,
    depth: THREE.Material,
    level: number,
    body: GuardRange,
    shadow: GuardRange,
    cast: boolean,
    name = names[level]!,
) {
    const create = (capacity: number) => {
        const geometry = new THREE.InstancedBufferGeometry()
        for (const [key, attribute] of Object.entries(source.attributes)) geometry.setAttribute(key, attribute)
        geometry.setIndex(source.index)
        geometry.name = name
        geometry.setDrawRange(body.start, body.count)
        const data = new THREE.InstancedInterleavedBuffer(new Float32Array(capacity * 8), 8)
        data.setUsage(THREE.DynamicDrawUsage)
        geometry.setAttribute('guardRoot', new THREE.InterleavedBufferAttribute(data, 4, 0))
        geometry.setAttribute('guardPose', new THREE.InterleavedBufferAttribute(data, 4, 4))
        return { geometry, data }
    }
    let { geometry, data } = create(level === 0 ? GUARD_LOD.high : level === 1 ? GUARD_LOD.close : 128)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.castShadow = cast
    mesh.receiveShadow = true
    mesh.customDepthMaterial = depth
    mesh.onBeforeShadow = () => geometry.setDrawRange(shadow.start, shadow.count)
    mesh.onAfterShadow = () => geometry.setDrawRange(body.start, body.count)
    group.add(mesh)
    const release = () => {
        // All levels reference the same static buffers. Only free the instance stream here.
        geometry.setIndex(null)
        for (const key in source.attributes) geometry.deleteAttribute(key)
        geometry.dispose()
    }
    let count = 0,
        first = Infinity,
        last = 0
    return {
        level,
        write(s: Soldier, y: number, motion: Pick<GuardMotion, 'row' | 'incline' | 'blend'>) {
            if (count === data.count) {
                const next = create(data.count * 2)
                next.data.array.set(data.array)
                release()
                geometry = mesh.geometry = next.geometry
                data = next.data
                first = 0
            }
            const i = count++ * 8,
                a = data.array
            const x = Math.fround(s.x),
                z = Math.fround(s.y),
                c = Math.fround(Math.cos(s.heading)),
                sn = Math.fround(Math.sin(s.heading))
            y = Math.fround(y)
            if (
                a[i] === x &&
                a[i + 1] === y &&
                a[i + 2] === z &&
                a[i + 3] === c &&
                a[i + 4] === motion.row &&
                a[i + 5] === motion.incline &&
                a[i + 6] === motion.blend &&
                a[i + 7] === sn
            )
                return
            a[i] = x
            a[i + 1] = y
            a[i + 2] = z
            a[i + 3] = c
            a[i + 4] = motion.row
            a[i + 5] = motion.incline
            a[i + 6] = motion.blend
            a[i + 7] = sn
            first = Math.min(first, i)
            last = i + 8
        },
        finish() {
            const changed = mesh.visible !== count > 0 || geometry.instanceCount !== count
            geometry.instanceCount = count
            mesh.visible = count > 0
            count = 0
            const bytes = last > 0 ? (last - first) * 4 : 0
            if (bytes) {
                for (const range of data.updateRanges) {
                    first = Math.min(first, range.start)
                    last = Math.max(last, range.start + range.count)
                }
                data.clearUpdateRanges()
                data.addUpdateRange(first, last - first)
                data.needsUpdate = true
            }
            first = Infinity
            last = 0
            return { bytes, changed }
        },
        dispose() {
            mesh.removeFromParent()
            geometry.dispose()
        },
    }
}

// Share immutable CPU templates across battles. Each scene owns its GPU resources.
const templates = new Map<TroopRig, ReturnType<typeof buildTroop>>()
export function createTroopRenderer(group: THREE.Group, load = loadGuard, atlas?: THREE.MeshStandardMaterial) {
    const base = createGuardCore(),
        motion = new GuardMotion()
    const batches = new Map<number, ReturnType<typeof createBatch>>()
    const movement = new TroopMotion()
    const poses = troopPoses()
    const material = new THREE.MeshStandardMaterial({ vertexColors: true })
    const closeMaterial = material.clone()
    if (atlas) closeMaterial.map = atlas.map
    animate(closeMaterial, poses, true)
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    animate(material, poses, true)
    animate(depth, poses)
    const previous = new WeakMap<Soldier, number>()
    const close = new Map<Soldier, number>()
    const candidates: { soldier: Soldier; score: number; high: boolean }[] = []
    const center = new THREE.Vector3()
    let hd: Model | undefined,
        requested = false,
        destroyed = false
    let focal = 0,
        ortho = false
    const { enter, exit } = GUARD_LOD
    function batch(level: number, cast: boolean, rig: TroopRig) {
        const key = ((rig.id + 1) * 5 + level) * 2 + Number(cast)
        let result = batches.get(key)
        if (!result) {
            if (rig.id >= 0) {
                let model = templates.get(rig)
                if (!model) {
                    model = buildTroop(rig)
                    templates.set(rig, model)
                }
                result = createBatch(
                    group,
                    model.geometry,
                    level < 2 ? closeMaterial : material,
                    depth,
                    level,
                    model.ranges[level]!,
                    model.ranges[4]!,
                    cast,
                    rig.name + ':lod' + level,
                )
                batches.set(key, result)
                return result
            }
            const source = level < 2 ? hd! : base
            const mat = level === 1 ? hd!.lighter : source.material
            result = createBatch(
                group,
                source.geometry,
                mat,
                base.depth,
                level,
                source.ranges[level < 2 ? level : level - 2]!,
                source.ranges[2]!,
                cast,
            )
            batches.set(key, result)
        }
        return result
    }
    return {
        select(soldiers: Soldier[], visibility: Visibility, view?: ArmyView, visible?: (s: Soldier) => boolean) {
            if (atlas && atlas.map !== closeMaterial.map) {
                closeMaterial.map = atlas.map
                closeMaterial.color.setScalar(1 / 0.8)
            }
            ortho = view?.camera.projectionMatrix.elements[15] === 1
            focal = view ? (view.viewportHeight * view.camera.projectionMatrix.elements[5]!) / 2 : 0
            close.clear()
            candidates.length = 0
            if (!view?.guardDetail || (!ortho && visibility.nearestCell > (10 * focal) / exit[1])) return
            for (let i = 0; i < soldiers.length; i++) {
                const s = soldiers[i]!
                const rig = rigs[s.owner][s.type],
                    height = rig.height
                if (rig.id === -1 && requested && !hd) continue
                center.set(s.x, visibility.baseY(i) + height / 2, s.y)
                const distance = (ortho ? 1 : visibility.distanceSquared(center)) / (height * height)
                const last = previous.get(s) ?? 4
                const limit = focal / (last <= 1 ? exit[1] : enter[1])
                if (
                    !Number.isFinite(distance) ||
                    distance > limit * limit ||
                    !visibility.onScreen(center, height) ||
                    (visible && !visible(s))
                )
                    continue
                if (rig.id === -1 && !requested) {
                    requested = true
                    load(base)
                        .then((model) => {
                            if (destroyed) model.dispose()
                            else hd = model
                        })
                        .catch((error) => console.warn('Guard HD unavailable. Using built-in guard LODs.', error))
                    continue
                }
                const reach = focal / (last === 0 ? exit[0] : enter[0])
                // Height determines eligibility. Rank by actual distance and screen
                // position so a rank of tall mounts cannot monopolise the close slots.
                const range = ortho ? 1 : Math.max(16 * 16, distance * height * height)
                center.project(view.camera)
                const focus = 1 + 5 * (center.x * center.x + center.y * center.y)
                candidates.push({
                    soldier: s,
                    score: range * focus * (last === 0 ? 0.9 : last === 1 ? 0.94 : 1),
                    high: distance <= reach * reach,
                })
            }
            candidates.sort((a, b) => a.score - b.score || a.soldier.id - b.soldier.id)
            let high = 0
            for (let i = 0; i < Math.min(candidates.length, GUARD_LOD.close); i++) {
                const c = candidates[i]!
                const useHigh = c.high && high < GUARD_LOD.high
                if (useHigh) high++
                close.set(c.soldier, useHigh ? 0 : 1)
            }
        },
        write(s: Soldier, y: number, time: number, surface: Surface, visibility: Visibility, cast: boolean) {
            const rig = rigs[s.owner][s.type],
                height = rig.height
            let level = close.get(s)
            if (level === undefined) {
                const last = previous.get(s) ?? 4
                center.set(s.x, y + height / 2, s.y)
                const distance = (ortho ? 1 : visibility.distanceSquared(center)) / (height * height)
                const field = focal / (last <= 2 ? exit[2] : enter[2])
                const line = focal / (last <= 3 ? exit[3] : enter[3])
                level = !focal || distance <= field * field ? 2 : distance <= line * line ? 3 : 4
            }
            previous.set(s, level)
            if (rig.id === -1) {
                motion.sample(base.clips, s, time, surface, level < 4)
                batch(level, cast, rig).write(s, y, motion)
            } else {
                movement.sample(rig, s, time, level < 4)
                batch(level, cast, rig).write(s, y, movement)
            }
            return level
        },
        finish() {
            let bytes = 0,
                changed = false
            for (const stream of batches.values()) {
                const update = stream.finish()
                bytes += update.bytes
                changed ||= update.changed
            }
            return { bytes, changed }
        },
        destroy() {
            destroyed = true
            for (const stream of batches.values()) stream.dispose()
            hd?.dispose()
            base.dispose()
            closeMaterial.dispose()
            poses.dispose()
            material.dispose()
            depth.dispose()
        },
    }
}
