import { DESERTION, LEASH, UNIT_STATS } from './battleConfig'
import type { SpatialHash } from './spatialHash'
import type { Point, Soldier, Squad, UnitType } from '../types/game'

export const leashOf = (s: Soldier) => s.type === 'archer' ? UNIT_STATS[s.owner].archer.range + 5 : LEASH[s.type]

const candidates: Soldier[] = []
const CLOSE = 20
// Scratch for the same synchronous scan as candidates.
const bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0 }

// Preserve the original inclusive Math.hypot decision at the rounding boundary.
function outsideReach(o: Point, p: Point, radius: number) {
    const dx = o.x - p.x, dy = o.y - p.y
    const diff = dx * dx + dy * dy - radius * radius
    return Math.abs(diff) < 1e-7 ? Math.hypot(dx, dy) > radius : diff > 0
}

// 騎兵は弓兵、弓兵は騎兵を優先する。範囲外の敵にも同じ補正を使ってスコアの下限を求める。
function score(distance: number, type: UnitType, preferred: boolean, current: boolean, ordered: boolean) {
    if (preferred) distance *= type === 'cavalry' ? .6 : .8
    if (current) distance *= .8
    if (ordered) distance *= .5
    return distance
}

/** 兵の標的と、逃走・脱走の判定に使う周囲の人数を調べる。 */
export function scanTargets(
    battle: { hash: SpatialHash; time: number }, s: Soldier, squad: Squad,
    slot: Point | undefined, leader: Point | undefined, reach: number, maxShift: number,
) {
    const stats = UNIT_STATS[s.owner][s.type]
    // 攻撃力のない兵（偵察兵）は敵も建設物も狙わない（周りの敵の数は士気のために数える）。
    const harmless = stats.attack <= 0
    const leash = leashOf(s)
    // 攻撃・破壊を指示された相手は遠くからでも見つけて向かう。
    const sight = squad.order === 'attack' || squad.order === 'demolish' ? stats.sight * 1.6 : stats.sight
    let best: Soldier | undefined
    let bestScore = Infinity
    let allies = 0, enemies = 0, ex = 0, ey = 0
    const sight2 = sight * sight
    // 味方の人数を使うのは逃走・脱走の判定だけ。発生し得ない兵は敵だけを探す。
    const canFlee = s.state !== 'flee' && s.id !== squad.leaderId && s.hp < s.maxHp * .35
    const canDesert = s.owner === 'cpu' && s.id !== squad.leaderId && s.hp < s.maxHp * DESERTION.hpBelow
        && squad.count < squad.size * DESERTION.squadBelow && DESERTION.types.includes(s.type)
    const morale = canFlee || canDesert
    const owner = morale ? undefined : s.owner === 'cpu' ? 'player' : 'cpu'
    const preferred = s.type === 'cavalry' ? 'archer' : s.type === 'archer' ? 'cavalry' : undefined
    // 近場で最良の標的が確定すれば、視界の残りは調べない。
    // セルは移動前の位置なので、このティックで先に動いた兵の最大変位を加える。
    const margin = maxShift + 1e-6
    let limit = sight
    // A wounded soldier still needs everybody in sight for the morale roll.
    const clip = !morale && (slot || leader) ? bounds : undefined
    if (clip) {
        const a = leash + margin, b = reach + margin
        clip.minX = Math.max(slot ? slot.x - a : -Infinity, leader ? leader.x - b : -Infinity)
        clip.maxX = Math.min(slot ? slot.x + a : Infinity, leader ? leader.x + b : Infinity)
        clip.minY = Math.max(slot ? slot.y - a : -Infinity, leader ? leader.y - b : -Infinity)
        clip.maxY = Math.min(slot ? slot.y + a : Infinity, leader ? leader.y + b : Infinity)
        const span = Math.max(s.x - clip.minX, clip.maxX - s.x, s.y - clip.minY, clip.maxY - s.y)
        limit = Math.min(limit, Math.max(0, span))
    }
    let radius = morale ? sight : Math.min(limit, CLOSE + margin)
    for (let pass = 0; pass < 2 && (morale || !harmless); pass++) {
        const count = battle.hash.collectNear(s.x, s.y, radius, candidates, owner, clip)
        for (let k = 0; k < count; k++) {
            const o = candidates[k]!
            if (o === s) continue
            const dx = o.x - s.x, dy = o.y - s.y, d2 = dx * dx + dy * dy
            if (d2 > sight2) continue
            // 逃げ出した兵は味方に数えない。
            if (o.owner === s.owner) { if (!o.desertion) allies++; continue }
            // 視界の外の敵は、いないのと同じ。
            if (o.spottedUntil <= battle.time) continue
            if (morale) { enemies++; ex += o.x; ey += o.y }
            if (harmless) continue
            const isOrderedTarget = squad.order === 'attack' && o.squadId === squad.targetSquadId
            if (!isOrderedTarget && d2 > stats.sight * stats.sight) continue
            const value = score(Math.sqrt(d2), s.type, o.type === preferred, o.id === s.targetId, isOrderedTarget)
            if (value >= bestScore) continue
            if (slot && outsideReach(o, slot, leash)) continue
            if (leader && outsideReach(o, leader, reach)) continue
            bestScore = value; best = o
        }
        if (pass === 1 || radius === limit) break
        // 範囲外の敵に優先補正をすべて適用しても勝てない場合だけ打ち切る。
        // 同点の可能性があれば、元の走査順で選び直す。
        const outside = score(CLOSE, s.type, preferred !== undefined, s.targetId >= 0, squad.order === 'attack')
        if (bestScore < outside) break
        // 最も有利な敵でも同点に届く距離まででよい。移動前のセルを拾うための余裕も残す。
        radius = Math.min(limit, CLOSE * bestScore / outside + margin)
        best = undefined
        bestScore = Infinity
    }
    return { best, bestScore, harmless, sight, canFlee, canDesert, allies, enemies, ex, ey }
}
