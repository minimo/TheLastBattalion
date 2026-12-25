import { DataUtils, Matrix4, Quaternion, Vector3, type DataTexture } from 'three'
import { METER } from '../../game/dimensions'
import type { Soldier } from '../../types/game'
import { B, staffTip, type TroopRig } from './troopRig'
import type { DrawSample } from './archery'
import { impactPitch } from './troopGait'
import { bend, segment } from './troopJoints'
import { packPose, poseRows } from './troopVariation'

type Surface = (x: number, z: number) => number
type Motion = Partial<DrawSample> & {
    row: number
    incline: number
    blend: number
    travelling: boolean
    heading?: number
    crossfade?: boolean
    bank?: number
    upper?: number
}
type Plant = { x: number; z: number; heading: number; held: boolean; mix: number; dx: number; dz: number; turn: number }
type Track = { feet: Plant[]; time: number; x: number; z: number; gait: number; heading: number; frame: number }

export const contactLimit = 12
const up = new Vector3(0, 1, 0)
const maxGrade = Math.tan((32 * Math.PI) / 180)
const guardGrade = Math.tan(Math.PI / 18)
const stepLimit = 0.22
// Prefer the side of a tread that does not cross the riser.
function tread(a: number, b: number) {
    return Math.abs(a - b) < 0.12 ? (a + b) / 2 : Math.abs(a) < Math.abs(b) ? a : b
}
const clamp = (v: number, limit: number) => Math.max(-limit, Math.min(limit, v))
const angle = (v: number) => Math.atan2(Math.sin(v), Math.cos(v))
// A stationary pose can span several render frames. Recheck the actual terrain
// samples, including local changes under a single boot or the staff tip.
class RestPose {
    rig?: TroopRig
    x = 0
    z = 0
    heading = 0
    seed = 0
    row = 0
    incline = 0
    blend = 0
    weight = 0
    drop = 0
    gx = 0
    gz = 0
    height = 0
    readonly probes = new Float64Array(4 * 5 * 3) // centre and four neighbours of each hoof
    count = 0

    matches(
        rig: TroopRig,
        s: Soldier,
        seed: number,
        motion: Motion,
        weight: number,
        gx: number,
        gz: number,
        height: number,
        surface: Surface,
    ) {
        if (
            this.rig !== rig ||
            this.x !== s.x ||
            this.z !== s.y ||
            this.heading !== (motion.heading ?? s.heading) ||
            this.seed !== seed ||
            this.row !== motion.row ||
            this.incline !== motion.incline ||
            this.blend !== motion.blend ||
            this.weight !== weight ||
            this.gx !== gx ||
            this.gz !== gz ||
            this.height !== height
        )
            return false
        for (let i = 0; i < this.count; i += 3)
            if (surface(this.probes[i]!, this.probes[i + 1]!) !== this.probes[i + 2]) return false
        return true
    }
}

// The Blender guard uses metres and a different bone order. All landmark
// coordinates below are in the same rest space as the skinning texture.
function landmarks(rig: TroopRig) {
    if (rig.id === -1)
        return [-1, 1].map((s, i) => ({
            bone: 14 + 3 * i,
            hip: new Vector3(s * 0.1, 0.83, 0),
            knee: new Vector3(s * 0.16, 0.46, i ? -0.08 : 0.17),
            foot: new Vector3(s * 0.16, 0.11, i ? -0.22 : 0.17),
        }))
    const legs = rig.rider ? rig.limbs : rig.legs
    return legs.map((leg, i) => ({
        bone: (rig.rider ? B.limb : B.hip) + i * 3,
        hip: leg.hip.clone().multiplyScalar(rig.scale),
        knee: ('joint' in leg ? leg.joint : leg.knee).clone().multiplyScalar(rig.scale),
        foot: ('foot' in leg ? leg.foot : leg.ankle).clone().multiplyScalar(rig.scale),
    }))
}

const legs = new WeakMap<TroopRig, ReturnType<typeof landmarks>>()

function staffLandmarks(rig: TroopRig) {
    const arm = rig.arms[1]!
    return {
        shoulder: arm.shoulder.clone().multiplyScalar(rig.scale),
        elbow: arm.elbow.clone().multiplyScalar(rig.scale),
        hand: arm.hand.clone().multiplyScalar(rig.scale),
        tip: staffTip(arm.hand).multiplyScalar(rig.scale),
    }
}
const staffs = new WeakMap<TroopRig, ReturnType<typeof staffLandmarks>>()

// Pin the sole in world space until lift-off. A contact never pulls a foot
// arbitrarily far during a collision, a sharp pivot or a replay seek.
function stabilize(p: Plant, sole: Vector3, s: Soldier, c: number, sn: number, width: number, limit: number, heading: number) {
    const x = sole.x * width
    if (sole.y <= 0.002) {
        if (!p.held) {
            p.x = s.x + METER * (c * x + sn * sole.z)
            p.z = s.y + METER * (c * sole.z - sn * x)
            p.heading = heading
            p.held = true
        }
        const dx = (p.x - s.x) / METER,
            dz = (p.z - s.y) / METER
        p.dx = (c * dx - sn * dz) / width - sole.x
        p.dz = sn * dx + c * dz - sole.z
        const scale = limit / Math.hypot(p.dx, p.dz)
        if (scale < 1) {
            p.dx *= scale
            p.dz *= scale
        }
        p.turn = clamp(angle(p.heading - heading), 0.85)
        p.mix = 1
    } else {
        p.held = false
        // Release only on ascent. Never reapply the old plant on descent.
        p.mix = Math.min(p.mix, Math.max(0, 1 - sole.y / 0.085))
    }
    sole.x += p.dx * p.mix
    sole.z += p.dz * p.mix
    return p.turn * p.mix
}

// Extra rows belong to this renderer. The static atlas is shared by other
// matches and preview windows, and must never receive per-soldier edits.
export class ContactPoses {
    private readonly rest = Array.from({ length: contactLimit }, () => new RestPose())
    private readonly feet = Array.from({ length: 4 }, () => ({
        flat: new Matrix4(),
        source: new Vector3(),
        sole: new Vector3(),
        turn: 0,
        rise: 0,
        boot: new Matrix4(),
        root: new Vector3(),
        goal: new Vector3(),
    }))
    private readonly local = new Matrix4()
    private readonly tilt = new Matrix4()
    private readonly rotation = new Matrix4()
    private readonly offset = new Matrix4()
    private readonly normal = new Vector3()
    private readonly orientation = new Quaternion()
    private readonly point = new Vector3()
    private readonly joint = new Vector3()
    private readonly armRoot = new Vector3()
    private readonly armGoal = new Vector3()
    private readonly tracks = new WeakMap<Soldier, Track>()
    private readonly start: number
    private readonly size: number
    private readonly data: Uint16Array
    private readonly pose: Matrix4[]
    private readonly sample: Float32Array
    // Keep the baked frame identifiable in inspection tools after the GPU
    // row has been redirected to a temporary terrain correction.
    private readonly sourceRows = new Float32Array(contactLimit)
    private readonly pending = new Set<number>()
    private uploaded = false
    private used = 0
    private frame = 0
    bytes = 0
    shadowChanged = false

    constructor(private readonly texture: DataTexture) {
        const image = texture.image
        this.start = image.height
        texture.userData.contactSources = this.sourceRows
        this.size = image.width * 4
        if (this.start + contactLimit > poseRows) throw Error('No room for contact poses')
        this.pose = Array.from({ length: this.size / 12 }, () => new Matrix4())
        this.sample = new Float32Array(this.size)
        const data = new Uint16Array((this.start + contactLimit) * this.size)
        data.set(image.data!)
        this.data = data
        image.data = data
        image.height += contactLimit
        // The first upload must include the baked rows, even if the camera
        // starts close to a marching soldier.
        texture.onUpdate = () => {
            this.uploaded = true
            this.pending.clear()
        }
    }

    begin() {
        this.frame++
        this.used = this.bytes = 0
        this.shadowChanged = false
    }

    private read(row: number, bone: number, target: Matrix4, blend = 0, next = 0) {
        const n = bone * 12
        // Guard gait rows carry time in their fractional part. Sample the
        // same instant on both grades, even for the unpitched sole probe.
        const frame = Math.floor(row)
        const phase = row - frame
        const first = frame * this.size + n,
            second = next * this.size + n
        const keepSample = target === this.pose[bone]
        for (let k = 0; k < 12; k++) {
            let a = DataUtils.fromHalfFloat(this.data[first + k]!)
            if (phase) a += (DataUtils.fromHalfFloat(this.data[first + this.size + k]!) - a) * phase
            let b = blend ? DataUtils.fromHalfFloat(this.data[second + k]!) : a
            if (blend && phase) b += (DataUtils.fromHalfFloat(this.data[second + this.size + k]!) - b) * phase
            const value = a + (b - a) * blend
            if (keepSample) this.sample[n + k] = value
            target.elements[(k % 4) * 4 + (k >> 2)] = value
        }
    }

    private write(weight: number, motion: Motion, cast: boolean, bones: number, drop: number) {
        this.sourceRows[this.used] = motion.row
        const row = this.start + this.used++
        const start = row * this.size
        let changed = false
        for (let j = 0; j < bones; j++) {
            const m = this.pose[j]!.elements
            for (let k = 0; k < 12; k++) {
                const i = 12 * j + k
                const value = this.sample[i]! * (1 - weight) + weight * m[(k % 4) * 4 + (k >> 2)]!
                const bits = DataUtils.toHalfFloat(value)
                if (this.data[start + i] !== bits) {
                    this.data[start + i] = bits
                    changed = true
                }
            }
        }
        // Unused slots in a foot soldier's baked row are all zero. Preserve
        // the same vertical offset and clear any previous rider's matrices.
        if (bones < this.pose.length) {
            const first = start + bones * 12,
                end = start + this.size
            const y = DataUtils.toHalfFloat(0 - weight * drop)
            for (let i = first; i < end; i++) {
                const bits = (i - first) % 12 === 7 ? y : 0
                if (this.data[i] !== bits) {
                    this.data[i] = bits
                    changed = true
                }
            }
        }
        if (changed) {
            this.bytes += this.size * 2
            this.shadowChanged ||= cast
            if (this.uploaded && !this.pending.has(row)) {
                this.texture.addUpdateRange(start, this.size)
                this.pending.add(row)
            }
            this.texture.needsUpdate = true
        }
        motion.row = row
        motion.incline = motion.blend = 0
    }

    adjust(
        rig: TroopRig,
        s: Soldier,
        time: number,
        surface: Surface,
        seed: number,
        motion: Motion,
        weight: number,
        cast: boolean,
    ) {
        if (weight <= 0 || s.state === 'dead' || this.used >= contactLimit) return
        const heading = motion.heading ?? s.heading
        const c = Math.cos(heading),
            sn = Math.sin(heading)
        // Match the packed buildScale applied after skinning, including the neutral ID.
        const traits = packPose(seed, 0) / poseRows
        const sx = 1 + ((traits & 7) - 3) * 0.015
        const sy = 1 + (((traits >> 3) & 7) - 3) * 0.01
        const span = rig.rider ? 2 : 1
        const east = surface(s.x + span, s.y),
            west = surface(s.x - span, s.y)
        const north = surface(s.x, s.y + span),
            south = surface(s.x, s.y - span)
        const gx = (east - west) / (2 * span)
        const gz = (north - south) / (2 * span)
        const grade = Math.hypot(gx, gz)
        if (!Number.isFinite(grade)) return
        const steep = grade > (rig.rider ? 0.005 : 0.01)
        if (!motion.travelling) {
            this.tracks.delete(s)
        }
        const cached = this.rest[this.used]!
        const baseHeight = surface(s.x, s.y)
        if (!Number.isFinite(baseHeight)) return
        const pitch = impactPitch(s, time)
        const bank = motion.bank ?? 0
        const draw = motion.drawMix ?? 0
        if (!pitch && !draw && !motion.travelling && cached.matches(rig, s, seed, motion, weight, gx, gz, baseHeight, surface)) {
            motion.row = this.start + this.used++
            motion.incline = motion.blend = 0
            return cached.drop
        }
        let chains = legs.get(rig)
        if (!chains) legs.set(rig, (chains = landmarks(rig)))
        let track = this.tracks.get(s)
        if (motion.travelling) {
            if (
                !track ||
                track.feet.length !== chains.length ||
                track.frame !== this.frame - 1 ||
                time < track.time ||
                time - track.time > 0.2 ||
                s.gait < track.gait ||
                s.gait - track.gait > METER ||
                Math.hypot(s.x - track.x, s.y - track.z) > METER ||
                Math.abs(angle(heading - track.heading)) > 0.8 ||
                (s.x === track.x && s.y === track.z && s.gait !== track.gait)
            ) {
                track = {
                    feet: chains.map(() => ({ x: 0, z: 0, heading: 0, held: false, mix: 0, dx: 0, dz: 0, turn: 0 })),
                    x: s.x,
                    z: s.y,
                    time,
                    gait: s.gait,
                    heading,
                    frame: this.frame,
                }
                this.tracks.set(s, track)
            }
            track.frame = this.frame
            track.x = s.x
            track.z = s.y
            track.heading = heading
            track.time = time
            track.gait = s.gait
        } else track = undefined

        let probes = 0
        const probe = (x: number, z: number) => {
            const h = surface(x, z)
            if (!motion.travelling) {
                cached.probes[probes++] = x
                cached.probes[probes++] = z
                cached.probes[probes++] = h
            }
            return Number.isFinite(h) ? h : baseHeight
        }
        // Invalidate even when the replacement turns out to be flat.
        cached.rig = undefined
        const groundAt = (p: Vector3) => {
            const dx = c * p.x * sx + sn * p.z,
                dz = c * p.z - sn * p.x * sx
            const rise = (probe(s.x + dx * METER, s.y + dz * METER) - baseHeight) / METER
            return clamp(rise, Math.min(rig.rider ? 0.78 : 0.43, stepLimit + maxGrade * Math.hypot(dx, dz))) / sy
        }
        // Sample only the soles first. Most straight, level steps need no
        // matrix solve or upload, but must still remember the landing.
        const upper = motion.upper ?? -1
        let corrected = steep || upper >= 0 || !!pitch || !!bank || !!draw
        const flatGuard = rig.id === -1 && motion.travelling
        for (let i = 0; i < chains.length; i++) {
            const { bone, foot } = chains[i]!
            const leg = this.feet[i]!
            // Use the flat guard clip to avoid applying the uphill pitch twice.
            this.read(motion.row, bone + 2, leg.flat, flatGuard && !motion.crossfade ? 0 : motion.blend, motion.incline)
            leg.source.copy(foot).setY(0).applyMatrix4(leg.flat)
            leg.sole.copy(leg.source)
            leg.turn = track ? stabilize(track.feet[i]!, leg.sole, s, c, sn, sx, rig.rider ? 0.39 : 0.23, heading) : 0
            leg.rise = groundAt(leg.sole)
            corrected ||=
                Math.abs(leg.rise) > 0.001 || Math.abs(leg.turn) > 0.001 || leg.sole.distanceToSquared(leg.source) > 0.000001
        }
        if (!corrected) return
        const factor = steep ? Math.min(1, maxGrade / grade) / sy : 0
        const normal = this.normal.set((sn * gz - c * gx) * sx * factor, 1, -(sn * gx + c * gz) * factor).normalize()
        const tilt = this.tilt.makeRotationFromQuaternion(this.orientation.setFromUnitVectors(up, normal))
        if (!motion.travelling) {
            cached.x = s.x
            cached.z = s.y
            cached.heading = heading
            cached.seed = seed
            cached.row = motion.row
            cached.incline = motion.incline
            cached.blend = motion.blend
            cached.weight = weight
            cached.gx = gx
            cached.gz = gz
            cached.height = baseHeight
        }
        // On foot the last active slot is the hem or the spear pennant.
        const bones = rig.id === -1 || rig.rider ? this.pose.length : (rig.pennant ?? rig.hem) + 1
        for (let i = 0; i < bones; i++) this.read(motion.row, i, this.pose[i]!, motion.blend, motion.incline)
        if (draw) {
            for (let i = 0; i < bones; i++) {
                this.read(motion.drawRow!, i, this.local, motion.blend, motion.drawIncline!)
                const src = this.local.elements, dst = this.pose[i]!.elements
                // A hidden arrow has a zero basis. Never scale a projectile
                // through the archer when changing between hidden and nocked.
                if (i === B.arrow && (!src[0] || !dst[0])) continue
                for (let k = 0; k < 15; k++) dst[k] = dst[k]! + (src[k]! - dst[k]!) * draw
            }
        }
        if (upper >= 0) {
            // Keep the moving hips (and all four legs of a mount). Anchor the
            // draw clip at the moving waist so grip, blade and scabbard stay
            // together. Fade the overlay at both ends of the draw.
            const progress = s.weaponReady ?? 0
            const t = Math.min(1, progress * 8, (1 - progress) * 8)
            const mix = t * t * (3 - 2 * t)
            const waist = this.point.set(0, rig.id < 0 ? 0.95 : (95 + rig.rise) * rig.scale, 0)
            const anchor = this.joint.copy(waist).applyMatrix4(this.pose[0]!)
            this.read(upper, 0, this.local)
            anchor.sub(waist.applyMatrix4(this.local))
            for (let i = 0; i < bones; i++) {
                if (rig.id < 0 ? i >= 14 && i < 20 : (i >= B.hip && i < B.arrow) || i >= B.mount) continue
                this.read(upper, i, this.local)
                const src = this.local.elements, dst = this.pose[i]!.elements
                src[12] += anchor.x
                src[13] += anchor.y
                src[14] += anchor.z
                for (let k = 0; k < 15; k++) dst[k] = dst[k]! + (src[k]! - dst[k]!) * mix
            }
        }
        if (pitch || bank) {
            // Turn and recoil around the waist. Feet and saddle must
            // not pull the mount off the ground. Never reuse this transient pose.
            const waist = rig.id < 0 ? 0.95 : (95 + rig.rise) * rig.scale
            const recoil = this.rotation.makeTranslation(0, waist, 0)
                .multiply(this.local.makeRotationX(rig.rider ? pitch * 0.6 : pitch))
                .multiply(this.offset.makeRotationZ(-bank))
                .multiply(this.offset.makeTranslation(0, -waist, 0))
            for (let i = 0; i < bones; i++) {
                if (rig.id < 0 ? i >= 14 && i < 20 : (i >= B.hip && i < B.arrow) || (rig.rider && i >= B.mount)) continue
                this.pose[i]!.premultiply(recoil)
            }
        }
        // The saddle and rider follow the mount about its chest, not the floor.
        if (rig.rider && steep) {
            const pivot = 105 * rig.scale
            const rotation = this.rotation
                .makeTranslation(0, pivot, 0)
                .multiply(tilt)
                .multiply(this.offset.makeTranslation(0, -pivot, 0))
            for (const m of this.pose) m.premultiply(rotation)
        }
        // Above the baked 10° grade, make room for the trailing leg for
        // the whole stride. Only use the slope common to both sides of
        // the centre probe so a single stair edge doesn't trigger a squat.
        let crouch = 0
        if (flatGuard && grade > guardGrade) {
            const forward = Math.abs(sn * gx + c * gz)
            const uneven =
                (Math.abs(sn * (east + west - 2 * baseHeight)) + Math.abs(c * (north + south - 2 * baseHeight))) / 2
            crouch = Math.min(0.18, Math.max(0, forward - uneven - guardGrade) * 0.5)
        }
        let drop = crouch
        for (let i = 0; i < chains.length; i++) {
            const { bone, hip, knee, foot } = chains[i]!
            const { sole, source, turn, flat, boot, root, goal } = this.feet[i]!
            const rise = this.feet[i]!.rise
            const dx = c * sole.x * sx + sn * sole.z,
                dz = c * sole.z - sn * sole.x * sx
            // If the centre plane does not predict the support height, fit
            // the boot to its own tread instead of tilting it across a ledge.
            let support = tilt
            if (Math.abs(rise * sy - gx * dx - gz * dz) > 0.009) {
                const x = s.x + dx * METER,
                    z = s.y + dz * METER
                const h = baseHeight + rise * sy * METER
                const r = 0.08 * METER
                const xSlope = tread((probe(x + r, z) - h) / r, (h - probe(x - r, z)) / r)
                const zSlope = tread((probe(x, z + r) - h) / r, (h - probe(x, z - r)) / r)
                const scale = Math.min(1, maxGrade / Math.hypot(xSlope, zSlope)) / sy
                normal.set((sn * zSlope - c * xSlope) * sx * scale, 1, -(sn * xSlope + c * zSlope) * scale).normalize()
                support = this.local.makeRotationFromQuaternion(this.orientation.setFromUnitVectors(up, normal))
            }
            // Shorten the uphill swing as the knee approaches the chest.
            // Leave the planted sole and the downhill reach unchanged.
            if (crouch && sole.y > 0.002) sole.y *= 1 - 2.4 * crouch * Math.min(1, Math.max(0, (rise + 0.09) / 0.18))
            sole.y += rise
            boot.makeTranslation(sole.x, sole.y, sole.z)
                .multiply(support)
                .multiply(this.rotation.makeRotationY(turn))
                .multiply(this.offset.makeTranslation(-source.x, -source.y, -source.z))
                .multiply(flat)
            root.copy(hip).applyMatrix4(this.pose[bone]!)
            goal.copy(foot).applyMatrix4(boot)
            // Only lower the pelvis for extra reach imposed by the terrain or turn.
            const reach = Math.max(
                hip.distanceTo(knee) + knee.distanceTo(foot),
                root.distanceTo(this.point.copy(foot).applyMatrix4(this.pose[bone + 2]!)),
            )
            const horizontal = (root.x - goal.x) ** 2 + (root.z - goal.z) ** 2
            drop = Math.max(drop, root.y - goal.y - Math.sqrt(Math.max(0, reach * reach - horizontal)))
        }
        drop = Math.min(drop, 0.18)
        for (let i = 0; i < bones; i++) this.pose[i]!.elements[13] -= drop
        for (let i = 0; i < chains.length; i++) {
            const { bone, hip, knee, foot } = chains[i]!
            const { root, goal, boot } = this.feet[i]!
            root.y -= drop
            // A fully extended leg has no reliable pole in its current pose.
            // Follow the same bend direction as the baked stride.
            const pole = motion.travelling
                ? this.point.set(i % 2 ? 0.13 : -0.13, 0, i >= 2 ? -1 : 1)
                : this.point.copy(knee).applyMatrix4(this.pose[bone]!).sub(root)
            const joint = bend(hip, knee, foot, root, goal, pole, this.joint)
            segment(hip, knee, root, joint, this.pose[bone]!)
            segment(knee, foot, joint, goal, this.pose[bone + 1]!)
            this.pose[bone + 2]!.copy(boot)
        }
        if (rig.pack) {
            // Lifting the tip alone would detach the staff from its grip.
            // Raise the hand and solve the elbow around the same shoulder.
            let staff = staffs.get(rig)
            if (!staff) staffs.set(rig, (staff = staffLandmarks(rig)))
            const grip = this.pose[B.right + 2]!
            const tip = this.point.copy(staff.tip).applyMatrix4(grip)
            const lift = groundAt(tip) + 0.018 - tip.y
            if (lift > 0) {
                grip.elements[13] += Math.min(lift, 0.38)
                const { shoulder, elbow, hand } = staff
                const root = this.armRoot.copy(shoulder).applyMatrix4(this.pose[B.right]!)
                const goal = this.armGoal.copy(hand).applyMatrix4(grip)
                const pole = this.point.copy(elbow).applyMatrix4(this.pose[B.right]!).sub(root)
                const mid = bend(shoulder, elbow, hand, root, goal, pole, this.joint)
                segment(shoulder, elbow, root, mid, this.pose[B.right]!)
                segment(elbow, hand, mid, goal, this.pose[B.right + 1]!)
            }
        }
        if (!motion.travelling && !pitch && !draw) {
            cached.count = probes
            cached.rig = rig
            cached.drop = weight * drop * sy * METER
        }
        this.write(weight, motion, cast, bones, drop)
        return weight * drop * sy * METER
    }
}
