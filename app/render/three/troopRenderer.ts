import * as THREE from 'three'
import type { Soldier } from '../../types/game'
import type { ArmyView, createArmyVisibility } from './armyVisibility'
import { gaitOffset, packPose, troopSeed } from './troopVariation'
import { rigs, type TroopRig } from './troopRig'
import { shadowIndex } from './troopShadow'
import { buildTroop } from './troopMesh'
import { TroopMotion, troopPoses } from './troopMotion'
import { animate, createGuardCore, loadGuard, type GuardRange } from './guardModel'
import { ContactPoses, contactLimit } from './troopContact'
import { GuardMotion, GUARD_LOD } from './guard'
type Surface = (x: number, z: number) => number
type Visibility = ReturnType<typeof createArmyVisibility>
type Model = Awaited<ReturnType<typeof loadGuard>>

const names = ['guard', 'guard:medium', 'guard:field', 'guard:line', 'guard:far']

// A template can serve several levels and survive multiple matches.
const shadows = new WeakMap<THREE.BufferGeometry, ReturnType<typeof shadowIndex>>()

// Close poses interpolate every step, so keep a single upload there.
// At LOD 4 only the position and primary row normally change on a march.
class TroopStream {
    readonly array: Float32Array
    readonly buffer: THREE.InstancedInterleavedBuffer
    private first = Infinity
    private last = 0
    // Skip gaps of at least 1 KiB, with at most four uploads per stream.
    private gaps = new Uint32Array(6)
    private gapCount = 0

    constructor(capacity: number, stride: number) {
        this.array = new Float32Array(capacity * stride)
        this.buffer = new THREE.InstancedInterleavedBuffer(this.array, stride).setUsage(THREE.DynamicDrawUsage)
    }

    mark(i: number) {
        if (this.last && i - this.last >= 256 && this.gapCount < this.gaps.length) {
            this.gaps[this.gapCount++] = this.last
            this.gaps[this.gapCount++] = i
        }
        this.first = Math.min(this.first, i)
        this.last = i + this.buffer.stride
    }

    finish() {
        if (!this.last) return 0
        // A skipped shadow pass may leave pending edits inside a gap. Cover the union then.
        if (this.buffer.updateRanges.length) {
            for (const range of this.buffer.updateRanges) {
                this.first = Math.min(this.first, range.start)
                this.last = Math.max(this.last, range.start + range.count)
            }
            this.buffer.clearUpdateRanges()
            this.gapCount = 0
        }
        let start = this.first, bytes = 0
        for (let i = 0; i <= this.gapCount; i += 2) {
            const end = i === this.gapCount ? this.last : this.gaps[i]!
            this.buffer.addUpdateRange(start, end - start)
            bytes += (end - start) * Float32Array.BYTES_PER_ELEMENT
            if (i < this.gapCount) start = this.gaps[i + 1]!
        }
        this.gapCount = 0
        this.buffer.needsUpdate = true
        this.first = Infinity
        this.last = 0
        return bytes
    }

    copyPrefix(source: TroopStream) {
        this.array.set(source.array)
        this.first = 0
        this.last = source.array.length
    }
}

function createBatch(
    group: THREE.Group,
    source: THREE.BufferGeometry,
    material: THREE.Material,
    depth: THREE.Material,
    level: number,
    body: GuardRange,
    silhouette: GuardRange,
    sharedWithBody: boolean,
    cast: boolean,
    name = names[level]!,
) {
    // Only the far body and the built-in guard share colour and depth indices.
    let prepared = cast && sharedWithBody ? shadows.get(source) : undefined
    if (cast && sharedWithBody && !prepared) {
        prepared = shadowIndex(source, silhouette, true)
        shadows.set(source, prepared)
    }
    const shadow = prepared?.range ?? silhouette
    const index = prepared?.index ?? source.index
    const split = level === 4
    const stride = split ? 4 : 8
    const poseOffset = split ? 0 : 4
    const create = (capacity: number) => {
        const geometry = new THREE.InstancedBufferGeometry()
        for (const [key, attribute] of Object.entries(source.attributes)) geometry.setAttribute(key, attribute)
        geometry.setIndex(index)
        geometry.name = name
        geometry.setDrawRange(body.start, body.count)
        const root = new TroopStream(capacity, stride)
        const pose = split ? new TroopStream(capacity, stride) : root
        geometry.setAttribute('guardRoot', new THREE.InterleavedBufferAttribute(root.buffer, 4, 0))
        geometry.setAttribute('guardPose', new THREE.InterleavedBufferAttribute(pose.buffer, 4, poseOffset))
        return { geometry, root, pose }
    }
    let { geometry, root, pose } = create(level === 0 ? GUARD_LOD.high : level === 1 ? GUARD_LOD.close : 128)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.castShadow = cast
    mesh.receiveShadow = true
    mesh.customDepthMaterial = depth
    // Offscreen casters follow the visible prefix in the same pose stream.
    // Keep the mesh active even when only its shadow reaches the camera.
    let submitted = 0,
        visible = 0
    mesh.onBeforeShadow = () => {
        geometry.instanceCount = submitted
        geometry.setDrawRange(shadow.start, shadow.count)
    }
    mesh.onAfterShadow = () => {
        geometry.instanceCount = visible
        geometry.setDrawRange(body.start, body.count)
    }
    group.add(mesh)
    const release = () => {
        // All levels reference the same static buffers. Only free the instance stream here.
        geometry.setIndex(null)
        for (const key in source.attributes) geometry.deleteAttribute(key)
        geometry.dispose()
    }
    // Each slot retains the angle that produced its two Float32 components.
    let angles = new Float64Array(root.buffer.count).fill(NaN)
    // Adjacent soldiers in a formation often share exactly the same heading.
    let heading = NaN,
        c = 0,
        sn = 0
    let count = 0,
        shadowOnly = 0
    return {
        level,
        write(s: Soldier, y: number, seed: number, motion: Pick<GuardMotion, 'row' | 'incline' | 'blend' | 'heading'>, only: boolean) {
            if (only) shadowOnly++
            if (count === root.buffer.count) {
                const next = create(root.buffer.count * 2)
                const previous = angles
                angles = new Float64Array(next.root.buffer.count).fill(NaN)
                angles.set(previous)
                next.root.copyPrefix(root)
                if (split) next.pose.copyPrefix(pose)
                release()
                geometry = mesh.geometry = next.geometry
                root = next.root
                pose = next.pose
            }
            const slot = count++
            const i = slot * stride,
                j = i + poseOffset
            const p = root.array,
                q = pose.array
            const x = Math.fround(s.x),
                z = Math.fround(s.y)
            y = Math.fround(y)
            if (p[i] !== x || p[i + 1] !== y || p[i + 2] !== z || p[i + 3] !== motion.row) {
                p[i] = x
                p[i + 1] = y
                p[i + 2] = z
                p[i + 3] = motion.row
                root.mark(i)
            }
            const secondary = packPose(seed, motion.incline)
            let changed = false
            if (angles[slot] !== motion.heading) {
                angles[slot] = motion.heading
                if (heading !== motion.heading) {
                    heading = motion.heading
                    c = Math.fround(Math.cos(heading))
                    sn = Math.fround(Math.sin(heading))
                }
                changed = q[j] !== c || q[j + 3] !== sn
                q[j] = c
                q[j + 3] = sn
            }
            const blend = Math.fround(motion.blend)
            if (changed || q[j + 1] !== secondary || q[j + 2] !== blend) {
                q[j + 1] = secondary
                q[j + 2] = blend
                pose.mark(i)
            }
        },
        finish() {
            const changed = submitted !== count || visible !== count - shadowOnly
            submitted = count
            visible = count - shadowOnly
            geometry.instanceCount = visible
            mesh.visible = submitted > 0
            count = shadowOnly = 0
            const bytes = root.finish() + (split ? pose.finish() : 0)
            return {
                bytes,
                changed,
                shadowChanged: cast && (changed || bytes > 0),
                shadowTriangles: cast ? submitted * (shadow.count / 3) : 0,
            }
        },
        dispose() {
            mesh.removeFromParent()
            geometry.dispose()
        },
    }
}

// Keep the overview independent of the much larger close-up buffers.
// Each group ends with the same shadow silhouette, even when zooming in first.
const groups = [[0, 1, 4], [2, 3, 4], [4]] as const
const templates = groups.map(() => new Map<TroopRig, ReturnType<typeof buildTroop>>())
const tallest = Math.max(...Object.values(rigs).flatMap((army) => Object.values(army).map((r) => r.height)))

function template(rig: TroopRig, tier: number) {
    const cache = templates[tier]!
    let model = cache.get(rig)
    if (!model) {
        model = buildTroop(rig, groups[tier]!)
        // Prepare dedicated depth ranges in the same idle slice as the mesh.
        if (tier !== 2) shadowIndex(model.geometry, model.ranges.at(-1)!, false)
        cache.set(rig, model)
    }
    return model
}

// Keep a short sorted prefix without allocating or sorting the full crowd.
// Store indices so the buffers never retain soldiers from a previous battle.
class FocusList {
    readonly entries
    count = 0

    constructor(limit: number) {
        this.entries = Array.from({ length: limit }, () => ({ index: 0, id: 0, score: 0, distance: 0, high: false }))
    }

    get cutoff() {
        return this.count < this.entries.length ? Infinity : this.entries[this.count - 1]!.score
    }

    offer(index: number, id: number, score: number, distance: number, high = false) {
        const list = this.entries
        let i = this.count
        if (i === list.length) {
            const last = list[i - 1]!
            if (score > last.score || (score === last.score && id >= last.id)) return
            i--
        } else this.count++
        const entry = list[i]!
        while (i > 0) {
            const prior = list[i - 1]!
            if (prior.score < score || (prior.score === score && prior.id <= id)) break
            list[i--] = prior
        }
        entry.index = index
        entry.id = id
        entry.score = score
        entry.distance = distance
        entry.high = high
        list[i] = entry
    }
}

export function createTroopRenderer(group: THREE.Group, load = loadGuard, atlas?: THREE.MeshStandardMaterial) {
    const base = createGuardCore(),
        motion = new GuardMotion()
    // The numeric key is bounded by rig count × five LODs × two shadow states.
    // Keep a dense list for finish/dispose and direct lookup for per-soldier writes.
    const batches: ReturnType<typeof createBatch>[] = []
    const byKey: ReturnType<typeof createBatch>[] = []
    const movement = new TroopMotion()
    const poses = troopPoses()
    const guardContact = new ContactPoses(base.poses)
    const troopContact = new ContactPoses(poses)
    const bowDrops = new Map<number, number>()
    const weights = new Map<Soldier, number>()
    const material = new THREE.MeshStandardMaterial({ vertexColors: true })
    const closeMaterial = material.clone()
    if (atlas) closeMaterial.map = atlas.map
    animate(closeMaterial, poses, true)
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    animate(material, poses, true)
    animate(depth, poses, true)
    const previous = new WeakMap<Soldier, number>()
    const close = new Map<Soldier, number>()
    const contacts = new FocusList(contactLimit + 1)
    const details = new FocusList(GUARD_LOD.close)
    const center = new THREE.Vector3()
    let hd: Model | undefined,
        requested = false,
        destroyed = false
    let fieldEnter2 = 0, fieldExit2 = 0, lineEnter2 = 0, lineExit2 = 0
    let focal = 0,
        ortho = false,
        overview = false,
        detail = false
    const { enter, exit } = GUARD_LOD

    // Prepare CPU templates in short idle slices, field levels first. Never
    // upload it until needed or substitute a lower level while waiting.
    const pending = [new Set<TroopRig>(), new Set<TroopRig>()] as const
    let idle: number | undefined
    function warm(deadline: IdleDeadline) {
        idle = undefined
        if (destroyed) return
        const end = performance.now() + 3
        while (pending[1].size || pending[0].size) {
            if (deadline.timeRemaining() < 5 || performance.now() >= end) {
                idle = requestIdleCallback(warm)
                break
            }
            const tier = pending[1].size ? 1 : 0
            const rig = pending[tier].values().next().value!
            pending[tier].delete(rig)
            template(rig, tier)
        }
    }

    function batch(level: number, cast: boolean, rig: TroopRig) {
        const key = ((rig.id + 1) * 5 + level) * 2 + Number(cast)
        let result = byKey[key]
        if (!result) {
            if (rig.id >= 0) {
                const tier = Math.floor(level / 2)
                const model = template(rig, tier)
                if (typeof requestIdleCallback === 'function') {
                    pending[tier]?.delete(rig)
                    if (tier === 2 && !templates[1]!.has(rig)) pending[1].add(rig)
                    if (detail && tier > 0 && !templates[0]!.has(rig)) pending[0].add(rig)
                    if (idle === undefined && (pending[1].size || pending[0].size)) idle = requestIdleCallback(warm)
                }
                result = createBatch(
                    group,
                    model.geometry,
                    level < 2 ? closeMaterial : material,
                    depth,
                    level,
                    model.ranges[level % 2]!,
                    model.ranges.at(-1)!,
                    tier === 2,
                    cast,
                    rig.name + ':lod' + level,
                )
            } else {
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
                    source === base,
                    cast,
                )
            }
            byKey[key] = result
            batches.push(result)
        }
        return result
    }
    return {
        bowDrop: (id: number) => bowDrops.get(id) ?? 0,
        select(soldiers: Soldier[], visibility: Visibility, view?: ArmyView, visible?: (s: Soldier) => boolean) {
            if (bowDrops.size) bowDrops.clear()
            if (atlas && atlas.map !== closeMaterial.map) {
                closeMaterial.map = atlas.map
                closeMaterial.color.setScalar(1 / 0.8)
            }
            ortho = view?.camera.projectionMatrix.elements[15] === 1
            detail = !!view?.guardDetail
            if (!detail) pending[0].clear()
            focal = view ? (view.viewportHeight * view.camera.projectionMatrix.elements[5]!) / 2 : 0
            // Camera thresholds are shared by every battalion in this view.
            fieldEnter2 = (focal / enter[2]) ** 2
            fieldExit2 = (focal / exit[2]) ** 2
            lineEnter2 = (focal / enter[3]) ** 2
            lineExit2 = (focal / exit[3]) ** 2
            close.clear()
            weights.clear()
            contacts.count = details.count = 0
            // Use the exit threshold so even a rider previously in LOD 3 must
            // be far. Cell bounds also cover wading and offscreen casters.
            const nearest = ortho ? 1 : visibility.nearestCell
            overview = focal > 0 && nearest > (tallest * focal) / exit[3]
            if (!view || nearest > (tallest * focal) / enter[2]) return
            const limit2 = fieldEnter2
            const closeEnter = (focal / enter[1]) ** 2,
                closeExit = (focal / exit[1]) ** 2
            const highEnter = (focal / enter[0]) ** 2,
                highExit = (focal / exit[0]) ** 2
            for (let i = 0; i < soldiers.length; i++) {
                const s = soldiers[i]!
                const rig = rigs[s.owner][s.type],
                    height = rig.height
                center.set(s.x, visibility.baseY(i) + height / 2, s.y)
                const distance = (ortho ? 1 : visibility.distanceSquared(center)) / (height * height)
                if (!Number.isFinite(distance) || distance > limit2) continue
                const last = previous.get(s) ?? 4
                const eligible = detail && distance <= (last <= 1 ? closeExit : closeEnter)
                const needsGuard = eligible && rig.id === -1 && !requested
                const canDetail = eligible && (rig.id !== -1 || !!hd)
                // Focus is at least one. Skip projection and visibility checks only
                // when even a centred soldier cannot qualify for either list.
                const range = ortho ? 1 : Math.max(16 * 16, distance * height * height)
                const bias = last === 0 ? 0.9 : last === 1 ? 0.94 : 1
                const best = range * bias
                if (!needsGuard && best > contacts.cutoff && (!canDetail || best > details.cutoff)) continue
                if (!visibility.onScreen(center, height) || (visible && !visible(s))) continue
                if (needsGuard) {
                    requested = true
                    load(base)
                        .then((model) => {
                            if (destroyed) model.dispose()
                            else hd = model
                        })
                        .catch((error) => console.warn('Guard HD unavailable. Using built-in guard LODs.', error))
                }
                center.project(view.camera)
                const focus = 1 + 5 * (center.x * center.x + center.y * center.y)
                const score = range * focus * bias
                contacts.offer(i, s.id, score, distance)
                if (canDetail) details.offer(i, s.id, score, distance, distance <= (last === 0 ? highExit : highEnter))
            }
            // The first excluded contact controls the fade. Its rank is independent
            // of mesh eligibility (including guards waiting for their HD asset).
            const edge = contacts.cutoff
            for (let i = 0; i < Math.min(contacts.count, contactLimit); i++) {
                const c = contacts.entries[i]!
                const weight = Math.min(1, (focal / Math.sqrt(c.distance) - enter[2]) / (exit[1] - enter[2]))
                weights.set(soldiers[c.index]!, weight * Math.min(1, 4 * (1 - c.score / edge)))
            }
            let high = 0
            for (let i = 0; i < details.count; i++) {
                const c = details.entries[i]!
                const useHigh = c.high && high < GUARD_LOD.high
                if (useHigh) high++
                close.set(soldiers[c.index]!, useHigh ? 0 : 1)
            }
        },
        write(
            s: Soldier,
            y: number,
            time: number,
            surface: Surface,
            visibility: Visibility,
            cast: boolean,
            shadowOnly = false,
            rig = rigs[s.owner][s.type],
        ) {
            const height = rig.height
            const last = previous.get(s) ?? 4
            let level = overview ? 4 : close.size ? close.get(s) : undefined
            if (level === undefined) {
                center.set(s.x, y + height / 2, s.y)
                const distance = (ortho ? 1 : visibility.distanceSquared(center)) / (height * height)
                const field = last <= 2 ? fieldExit2 : fieldEnter2
                const line = last <= 3 ? lineExit2 : lineEnter2
                level = !focal || distance <= field ? 2 : distance <= line ? 3 : 4
            }
            // Absence is LOD 4. Clear prior detail only for submitted soldiers.
            if (last !== level) {
                if (level === 4) previous.delete(s)
                else previous.set(s, level)
            }
            const seed = troopSeed(s.id)
            const weight = level < 3 && !shadowOnly && weights.size ? (weights.get(s) ?? 0) : 0
            if (rig.id === -1) {
                motion.sample(base.clips, s, time, surface, level < 4, gaitOffset(seed), weight)
                if (weight > 0) guardContact.adjust(rig, s, time, surface, seed, motion, weight, cast)
                batch(level, cast, rig).write(s, y, seed, motion, shadowOnly)
            } else {
                movement.sample(rig, s, time, level < 4, gaitOffset(seed), weight)
                if (weight > 0) {
                    const drop = troopContact.adjust(rig, s, time, surface, seed, movement, weight, cast)
                    if (drop && rig.bow) bowDrops.set(s.id, drop)
                }
                batch(level, cast, rig).write(s, y, seed, movement, shadowOnly)
            }
            return level
        },
        finish() {
            let bytes = 0,
                shadowTriangles = 0,
                shadowChanged = false,
                changed = false
            for (const stream of batches) {
                const update = stream.finish()
                bytes += update.bytes
                changed ||= update.changed
                shadowChanged ||= update.shadowChanged
                shadowTriangles += update.shadowTriangles
            }
            bytes += guardContact.bytes + troopContact.bytes
            shadowChanged ||= guardContact.shadowChanged || troopContact.shadowChanged
            guardContact.begin()
            troopContact.begin()
            return { bytes, changed, shadowChanged, shadowTriangles }
        },
        destroy() {
            destroyed = true
            if (idle !== undefined) cancelIdleCallback(idle)
            for (const stream of batches) stream.dispose()
            hd?.dispose()
            base.dispose()
            closeMaterial.dispose()
            poses.dispose()
            material.dispose()
            depth.dispose()
        },
    }
}
