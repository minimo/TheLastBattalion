import { describe, expect, it } from 'vitest'
import type { Soldier } from '../types/game'
import { readyToAttack, updateWeaponPose } from './weapon'

describe('初撃の構え', () => {
    it.each(['player', 'cpu'] as const)('%s の騎兵は接近中に構え、突撃を遅らせず、戦闘が終わると槍を立てる', (owner) => {
        const s = { type: 'cavalry', owner, state: 'fight', moving: true, attackTimer: 0, swing: 0 } as Soldier
        updateWeaponPose(s, .175)
        expect(s.weaponReady).toBeCloseTo(.5)
        s.moving = false
        expect(readyToAttack(s, 1 / 30)).toBe(true)
        updateWeaponPose(s, 1 / 30)
        expect(s.weaponReady).toBe(1)
        s.state = 'hold'
        updateWeaponPose(s, .6)
        expect(s.weaponReady).toBe(0)
    })
    for (const [type, seconds] of [['infantry', .8], ['pikeman', .55], ['archer', .77]] as const) {
        it(type + ' は構え終わってから攻撃し、連撃では準備を繰り返さない', () => {
            const s = { type, owner: 'player', attackTimer: -2 } as Soldier
            const dt = 1 / 30
            let elapsed = 0
            do {
                s.attackTimer -= dt
                elapsed += dt
                if (readyToAttack(s, dt)) break
                expect(elapsed).toBeLessThan(seconds + 2 * dt)
            } while (true)
            expect(s.weaponReady).toBe(1)
            expect(elapsed).toBeGreaterThanOrEqual(seconds - 1e-6)
            expect(readyToAttack(s, dt)).toBe(true)
            s.weaponReady = 0
            s.attackTimer = 1.5
            expect(readyToAttack(s, dt)).toBe(false)
            expect(s.attackTimer).toBe(1.5)
        })
    }
})
