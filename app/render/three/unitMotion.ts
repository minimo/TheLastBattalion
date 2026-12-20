import type * as THREE from 'three'
import type { Soldier } from '../../types/game'

/** The exported mount pairs have two equal index ranges, left then right.
 * Draw the left leg twice with independent transforms. If an edited mesh no
 * longer has that layout, retain the paired model and its original pivot. */
export function separateMountLegs(geometry: THREE.BufferGeometry, pivot: THREE.Vector3) {
    const index = geometry.index
    if (!index || index.count % 6) return
    const vertices = geometry.getAttribute('position')
    let bottom = Infinity, min = Infinity, max = -Infinity
    for (let i = 0; i < index.count; i++) {
        const j = index.getX(i)
        const x = vertices.getX(j), y = vertices.getY(j)
        if (i >= index.count / 2) {
            if (x <= 0) return
            continue
        }
        if (x >= 0) return
        if (y < bottom) { bottom = y; min = max = x }
        if (y === bottom) { min = Math.min(min, x); max = Math.max(max, x) }
    }
    geometry.setDrawRange(0, index.count / 2)
    return pivot.clone().setX(pivot.x - min - max)
}

/** 脚をX軸で傾けたとき、靴底・蹄の最下点を地面に合わせるための上下移動量。
 * 靴の形と関節の位置は兵種ごとに違う。頂点の探索はモデル生成時だけ行う。 */
const MAX_ANGLE = .6
const INTERVALS = 64
export function soleOffsets(geometry: THREE.BufferGeometry, pivotY: number) {
    const positions = geometry.getAttribute('position')
    const offsets = new Float32Array(INTERVALS + 1)
    for (let i = 0; i <= INTERVALS; i++) {
        const angle = (2 * i / INTERVALS - 1) * MAX_ANGLE
        const sin = Math.sin(angle), cos = Math.cos(angle)
        let bottom = Infinity
        for (let j = 0; j < positions.count; j++) {
            bottom = Math.min(bottom, positions.getY(j) * cos - positions.getZ(j) * sin)
        }
        offsets[i] = -pivotY - bottom
    }
    return offsets
}

export function groundOffset(table: Float32Array, angle: number) {
    const sample = Math.min(INTERVALS, Math.max(0, (angle + MAX_ANGLE) * (INTERVALS / (2 * MAX_ANGLE))))
    const i = Math.min(INTERVALS - 1, Math.floor(sample))
    return table[i]! + (table[i + 1]! - table[i]!) * (sample - i)
}

const smooth = (t: number) => t * t * (3 - 2 * t)

/** 同じ移動距離・攻撃残り時間から毎回同じ姿勢を求める。フレームごとの積算はしない。
 * 描画ループで一体ずつ使い回す。値は各部位の行列に書き出し、兵士には保持しない。 */
export class UnitMotion {
    phase = 0
    bob = 0
    frontAngle = 0
    backAngle = 0
    frontLift = 0
    backLift = 0
    rightFrontAngle = 0
    rightBackAngle = 0
    rightFrontLift = 0
    rightBackLift = 0
    pitch = 0
    thrust = 0
    aiming = false
    nocked = false

    sample(s: Soldier, mounted: boolean, detailed: boolean) {
        const alive = s.state !== 'dead'
        this.phase = s.gait * (mounted ? .42 : 1) + s.id * 2.4
        const speed2 = s.vx * s.vx + s.vy * s.vy
        this.frontLift = this.backLift = this.frontAngle = this.backAngle = this.bob = 0
        this.rightFrontAngle = this.rightBackAngle = this.rightFrontLift = this.rightBackLift = 0
        if (alive && speed2 > .04) {
            const speed = Math.min(1, Math.sqrt(speed2) / (mounted ? 10 : 5))
            const step = Math.sin(this.phase) * speed
            this.frontAngle = step * (mounted ? .38 : .44)
            this.backAngle = -this.frontAngle
            if (detailed) {
                // +Z is forward. The foot travels backwards on the ground and lifts on the return.
                const travel = Math.cos(this.phase)
                const lift = mounted ? .94 : .66
                this.frontLift = travel < 0 ? travel * travel * speed * lift : 0
                if (mounted) {
                    // The hind pair follows the forelegs with a short delay.
                    const hind = this.phase - .52
                    this.backAngle = -Math.sin(hind) * speed * .41
                    const recovery = Math.max(0, Math.cos(hind))
                    this.backLift = recovery * recovery * speed * lift
                    // At a trot the diagonals alternate. At speed, shorten the
                    // interval between the two forefeet and between the hind feet.
                    const gallop = smooth(Math.min(1, Math.max(0, (speed2 - 144) / 640)))
                    const right = this.phase + Math.PI - 2.16 * gallop
                    const rightHind = right - .52
                    this.rightFrontAngle = Math.sin(right) * speed * .38
                    this.rightBackAngle = -Math.sin(rightHind) * speed * .41
                    const foreLift = Math.min(0, Math.cos(right))
                    const hindLift = Math.max(0, Math.cos(rightHind))
                    this.rightFrontLift = foreLift * foreLift * speed * lift
                    this.rightBackLift = hindLift * hindLift * speed * lift
                    this.bob = speed * (.12 - .24 * travel)
                } else {
                    this.backLift = travel > 0 ? travel * travel * speed * lift : 0
                    this.bob = speed * (.11 - .32 * (1 - travel * travel))
                }
            }
        }

        const remaining = alive ? s.swing : 0
        this.aiming = detailed && alive && s.type === 'archer'
            && (remaining > 0 || s.state === 'fight' && !s.moving && s.aim > 0)
        this.nocked = this.aiming && remaining <= .35 && s.arrows > 0
        this.pitch = this.thrust = 0
        if (s.type === 'archer') {
            // The projectile has already left at .7s. Lower the bow briefly, then re-nock.
            if (this.aiming) {
                const release = remaining > .35 ? Math.sin((.7 - remaining) * Math.PI / .35) : 0
                this.pitch = -Math.min(.55, Math.max(0, s.aim)) + release * .14
            }
            return
        }
        // The attack clock counts down from .45s. Reach quickly, then recover more slowly.
        const stroke = remaining > 0 ? smooth(Math.min(remaining / .31, Math.max(0, (.45 - remaining) / .14))) : 0
        switch (s.type) {
            case 'pikeman':
                this.pitch = .055 * stroke
                this.thrust = 1.16 * stroke
                break
            case 'cavalry':
                this.pitch = .16 * stroke
                this.thrust = .64 * stroke
                break
            case 'engineer':
                this.pitch = -.19 + 1.21 * stroke
                break
            default:
                this.pitch = -.15 + 1.04 * stroke
        }
    }
}
