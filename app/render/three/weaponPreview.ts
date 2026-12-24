import type { Soldier } from '../../types/game'
import { prepareDuration, windupDuration } from '../../game/weapon'

// Both viewers can scrub directly to any point in a first attack.
// The battlefield advances these same fields one simulation tick at a time.
type Fighter = Pick<Soldier, 'owner' | 'type'>
type Preview = Pick<Soldier, 'state' | 'weaponReady' | 'attackTimer' | 'swing'> & Fighter
export const contactTime = (unit: Fighter) => prepareDuration(unit) + windupDuration(unit)

export function previewWeapon(s: Preview, t: number, readyOnly: boolean) {
    const prepare = prepareDuration(s)
    const contact = contactTime(s)
    const bow = s.type === 'archer'
    const spear = s.type === 'pikeman' || s.type === 'cavalry'
    s.weaponReady = prepare ? Math.min(1, t / prepare) : 1
    s.state = t === 0 ? 'hold' : 'fight'
    s.attackTimer = readyOnly ? 1 : contact - t
    s.swing = 0
    if (t < prepare) {
        if (bow) return s.weaponReady < 0.55 ? '弓を起こして矢を取る' : '矢をつがえて引く'
        if (spear) return '槍を構える'
        return s.owner === 'player' ? '抜剣' : '斧を構える'
    }
    if (readyOnly) return bow ? '引き絞り' : '戦闘姿勢'
    if (t < contact) return bow ? '狙いを定める' : spear ? '突きの準備' : '振りかぶり'
    s.swing = Math.max(0, (bow ? 0.7 : 0.45) - (t - contact))
    if (bow) return s.swing > 0.35 ? '発射 → 弓を下ろす' : s.swing > 0 ? 'つがえて引く' : '引き絞り'
    return t < contact + 0.06 ? '命中' : s.swing > 0 ? '振り抜き → 復帰' : '構え直し'
}
