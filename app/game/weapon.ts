import type { Soldier } from '../types/game'

type Fighter = Pick<Soldier, 'type' | 'owner'>

export function prepareDuration(s: Fighter) {
    if (s.type === 'infantry') return s.owner === 'player' ? .6 : .35
    if (s.type === 'pikeman' || s.type === 'cavalry') return .35
    return s.type === 'archer' ? .7 : 0
}

export const windupDuration = (s: Fighter) => s.type === 'archer' ? .07 : .2

// 両軍の騎兵は接敵前に槍を倒す。突撃直後も攻撃待ち時間を延ばさない。
export function updateWeaponPose(s: Soldier, dt: number) {
    if (s.state === 'fight' || s.state === 'assault') {
        if (s.type === 'cavalry') {
            const striking = s.swing || (!s.moving && s.attackTimer <= windupDuration(s))
            s.weaponReady = striking ? 1 : Math.min(1, (s.weaponReady ?? 0) + dt / prepareDuration(s))
        }
    } else if (s.weaponReady && !s.swing) {
        s.weaponReady = Math.max(0, s.weaponReady - dt / .6)
    }
}

// 射程内に入ったときだけ構える。初撃の準備は残りの攻撃待ち時間と並行し、
// 構えたままの連撃や標的の切り替えには加算しない。
export function readyToAttack(s: Soldier, dt: number) {
    if (s.type === 'cavalry') return s.attackTimer <= 0
    const duration = prepareDuration(s)
    if (duration) {
        const progress = s.weaponReady ?? 0
        if (progress < 1) {
            s.weaponReady = Math.min(1, progress + dt / duration)
            s.attackTimer = Math.max(s.attackTimer, (1 - s.weaponReady) * duration + windupDuration(s))
        }
    }
    return s.attackTimer <= 0
}
