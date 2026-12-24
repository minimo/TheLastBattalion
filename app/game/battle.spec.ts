import { describe, expect, it } from 'vitest'
import { generateMap } from './mapGenerator'
import { createMulberry32, hashString } from './random'
import {
    cohesionRadius, companyLeader, companyPosition, companySquads, createBattle, isBlocked, moveFormation, orderArmy, orderAttack, orderBuild, orderCompany, orderCompanyAttack, orderCompanyMove, orderConstruct,
    canOccupy, orderDemolish, orderHold, orderMove, orderOccupy, orderResupply,
    orderRetreat, placementArea, placementMap, placeUnit, previewCompanyRoute, previewConstruction, previewPlacement, redeployArmy, setFormation, squadPosition, staminaFactor, summarize, updateBattle,
} from './battle'
import { createCpuCommander } from './cpuCommander'
import { isSquadSeen } from './vision'
import { axes, COMPANY_MAX_SQUADS, FORMATIONS, joinsCompany, slotOffset, squadBlock, SQUAD_SIZE, toWorld } from './formation'
import { FORT_DEPTH, FORT_WIDTH, fortFootprint, isBlockedLocal, localToGrid } from './fortLayout'
import { CASTLE_ASSAULT_CELLS, CASTLE_PLAN_DEPTH as CASTLE_DEPTH, CASTLE_PLAN_WIDTH as CASTLE_WIDTH, castleCell, isCastleBlocked } from './castleLayout'
import { findPath } from './pathfinding'
import { TILE_PX, TILE_VARIANT } from './constants'
import { ARROWS_PER_ARCHER, COMPANY, CONSTRUCTION, FORT_REFILL_RANGE, OUTPOST_MAX_RISE, fortVicinityOf, INITIAL_SQUADS, PIKEMAN, SHIELD, SIEGE_ATTACKER_SQUADS, STAMINA, SUPPLY_CHARGES, UNIT_COST, UNIT_STATS } from './battleConfig'
import { TILE } from './constants'
import { DIMENSIONS, m } from './dimensions'
import { getCellHeight, getPlayableTile, PLAYABLE_GRID_MAX, PLAYABLE_GRID_MIN, setConstructionTile } from './playableArea'
import { getTerrainSpeedMultiplier, getTileCost, WATER_SPEED } from './terrain'
import { MAP_TYPES, mapTypeForMode, mapTypeOf } from './mapType'
import { armyBudget, cpuDeployment, defaultDeployment, deployedCost, deployedCount, deployLimit, DEPLOYMENT_PRESETS, DEPLOYMENT_SCALES, normalizeDeployment, plannedCompanies, presetDeployment, UNIT_TYPES, type DeploymentPlan } from './deployment'
import type { BattleMode, MapType, Squad, UnitType } from '../types/game'

const makeBattle = (seed: string, mode: BattleMode = 'field', mapType: MapType = mapTypeForMode(mode, 'standard'), plan?: DeploymentPlan) => {
    const { mapGrid } = generateMap(createMulberry32(hashString(seed)), mapType)
    return createBattle(mapGrid, createMulberry32(hashString(seed) ^ 99), mode, plan ? { player: plan } : {})
}

/** 地形や布陣で所要時間が変わる行動は、完了した瞬間を調べる。 */
function runUntil(battle: ReturnType<typeof makeBattle>, seconds: number, done: () => boolean) {
    for (let frame = 0; frame < seconds * 30 && !done(); frame++) updateBattle(battle, 1 / 30)
    expect(done(), `${seconds}秒以内に完了`).toBe(true)
}

/** 小隊を中隊から外す（中隊の範囲に縛られない、小隊だけの動きを試すため）。 */
const leaveCompany = (battle: ReturnType<typeof makeBattle>, squad: Squad) => {
    const company = battle.companyById.get(squad.companyId)
    if (company) company.squadIds = company.squadIds.filter(id => id !== squad.id)
    squad.companyId = -1
}

/**
 * 経路が通れないマスを通らないか（4pxごとに調べる）。findPath は一直線に並ぶ中間点を省くので、
 * 通れる経路でも2点だけになることがある。経路が見つからないときの直線は、ここで柵や壁にかかって失敗する。
 */
const routeIsClear = (battle: ReturnType<typeof makeBattle>, path: { x: number; y: number }[]) => path.every((b, i) => {
    if (i === 0) return true
    const a = path[i - 1]!, steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 4))
    for (let k = 0; k <= steps; k++) if (isBlocked(battle.grid, a.x + (b.x - a.x) * k / steps, a.y + (b.y - a.y) * k / steps)) return false
    return true
})

/**
 * from にいちばん近い、拠点を建てられる地点。工兵のすぐ前が山や川のこともあるので、決まった向きには置かず近い順に探す。
 */
const outpostSpot = (battle: ReturnType<typeof makeBattle>, from: { x: number; y: number }) => {
    for (let radius = 60; radius <= 800; radius += 20) for (let k = 0; k < 16; k++) {
        const point = { x: from.x + Math.cos(k * Math.PI / 8) * radius, y: from.y + Math.sin(k * Math.PI / 8) * radius }
        if (previewConstruction(battle, 'player', 'outpost', point).valid) return point
    }
    throw new Error('拠点を建てられる地点がない')
}

/** from にいちばん近い、橋を架けられる川の地点。 */
const riverSpot = (battle: ReturnType<typeof makeBattle>, from: { x: number; y: number }) => {
    let best: { x: number; y: number } | undefined, bestDistance = Infinity
    for (let gy = PLAYABLE_GRID_MIN; gy <= PLAYABLE_GRID_MAX; gy++) for (let gx = PLAYABLE_GRID_MIN; gx <= PLAYABLE_GRID_MAX; gx++) {
        const point = { x: gx * TILE_PX, y: gy * TILE_PX }, distance = Math.hypot(point.x - from.x, point.y - from.y)
        if (distance >= bestDistance || getPlayableTile(battle.grid, gx, gy) !== TILE.WATER) continue
        if (previewConstruction(battle, 'player', 'bridge', point).valid) { best = point; bestDistance = distance }
    }
    if (!best) throw new Error('橋を架けられる川がない')
    return best
}

describe('砦の配置', () => {
    it('砦の中の通れるマスはすべて正門につながっている', () => {
        const open = new Set<string>()
        for (let lx = 1; lx < FORT_DEPTH - 1; lx++) for (let ly = 1; ly < FORT_WIDTH - 1; ly++) if (!isBlockedLocal(lx, ly)) open.add(`${lx},${ly}`)
        const seen = new Set(['11,7'])
        const queue = [[11, 7]]
        while (queue.length) {
            const [x, y] = queue.pop()!
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const k = `${x! + dx!},${y! + dy!}`
                if (open.has(k) && !seen.has(k)) { seen.add(k); queue.push([x! + dx!, y! + dy!]) }
            }
        }
        for (const cell of open) expect(seen.has(cell), cell).toBe(true)
    })
})

describe('城の配置', () => {
    const inside = (lx: number, ly: number) => lx >= 0 && lx < CASTLE_DEPTH && ly >= 0 && ly < CASTLE_WIDTH && castleCell(lx, ly) !== 'outside'
    const flood = (start: [number, number], open: (lx: number, ly: number) => boolean, diagonal: boolean) => {
        const seen = new Set([start.join(',')])
        const queue = [start]
        const steps = diagonal ? [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] : [[1, 0], [-1, 0], [0, 1], [0, -1]]
        while (queue.length) {
            const [x, y] = queue.pop()!
            for (const [dx, dy] of steps) {
                const nx = x + dx!, ny = y + dy!
                if (nx < -2 || ny < -2 || nx > CASTLE_DEPTH + 1 || ny > CASTLE_WIDTH + 1 || seen.has(`${nx},${ny}`) || !open(nx, ny)) continue
                seen.add(`${nx},${ny}`)
                queue.push([nx, ny])
            }
        }
        return seen
    }
    it('城の中の通れるマスはすべて正門につながり、本陣の攻撃地点に届く', () => {
        const passable = (lx: number, ly: number) => !inside(lx, ly) || !isCastleBlocked(castleCell(lx, ly))
        const seen = flood([CASTLE_DEPTH, Math.floor(CASTLE_WIDTH / 2)], passable, false)
        for (let lx = 0; lx < CASTLE_DEPTH; lx++) for (let ly = 0; ly < CASTLE_WIDTH; ly++) {
            if (inside(lx, ly) && !isCastleBlocked(castleCell(lx, ly))) expect(seen.has(`${lx},${ly}`), `${lx},${ly}`).toBe(true)
        }
        for (const [lx, ly] of CASTLE_ASSAULT_CELLS) expect(castleCell(lx, ly)).toBe('terrace')
    })
    it('城壁は正門のほかに斜めにもすり抜けられない', () => {
        // 正門を塞ぐと、外から（斜めの移動を含めても）城の中へ入れない。
        const sealed = (lx: number, ly: number) => {
            if (!inside(lx, ly)) return true
            const cell = castleCell(lx, ly)
            return !isCastleBlocked(cell) && cell !== 'gate'
        }
        const outside = flood([-2, -2], sealed, true)
        for (let lx = 0; lx < CASTLE_DEPTH; lx++) for (let ly = 0; ly < CASTLE_WIDTH; ly++) {
            if (inside(lx, ly) && !isCastleBlocked(castleCell(lx, ly)) && castleCell(lx, ly) !== 'gate') expect(outside.has(`${lx},${ly}`), `${lx},${ly}`).toBe(false)
        }
    })
})

describe('戦闘', () => {
    // 613061・657675・903052 は戦場の中心が川のマップ（以前は砦を置けずに止まっていた）。
    for (const seed of ['123456', '777777', '424242', '100001', '851651', '795704', '248222', '512108', '587029', '102398', '454739', '999999', '613061', '657675', '903052']) {
        it(`両軍の砦が戦場の左右にほどよい距離で置かれ、互いに行き来できる（SEED ${seed}）`, () => {
            const battle = makeBattle(seed)
            const [human, monster] = battle.forts
            expect(human!.owner).toBe('player')
            // 陣地の中心どうしは DIMENSIONS.campDistance を目安に置く。地形が悪ければ後ろや横へずらすので、目安の1.4倍までを許す。
            const target = m(DIMENSIONS.campDistance)
            expect(human!.x).toBeLessThan(monster!.x - target * .6)
            expect(Math.hypot(monster!.x - human!.x, monster!.y - human!.y)).toBeLessThan(target * 1.4)
            for (const fort of battle.forts) {
                for (const p of fort.assaultPoints) expect(isBlocked(battle.grid, p.x, p.y)).toBe(false)
                const wall = localToGrid(fort, 0, 3)
                expect(isBlocked(battle.grid, wall.gx * TILE_PX, wall.gy * TILE_PX)).toBe(true)
            }
            const path = findPath(battle.grid, human!.assaultPoints[0]!.x, human!.assaultPoints[0]!.y, monster!.assaultPoints[0]!.x, monster!.assaultPoints[0]!.y)
            expect(routeIsClear(battle, path)).toBe(true)
            const total = (Object.keys(INITIAL_SQUADS) as UnitType[]).reduce((sum, type) => sum + INITIAL_SQUADS[type] * SQUAD_SIZE[type], 0)
            const summary = summarize(battle)
            expect(summary.player.total).toBeGreaterThan(total * .9)
            expect(summary.cpu.total).toBeGreaterThan(total * .9)
        })
    }

    it('突撃を命じると両軍がぶつかり、戦死者が出る', () => {
        const battle = makeBattle('123456')
        const commander = createCpuCommander(battle)
        orderArmy(battle, 'player', 'charge')
        // 開戦から約2分は昼で魔王軍の足が遅いので、ぶつかるまでに時間がかかる。
        for (let t = 0; t < 120 && !battle.winner; t += 1 / 30) { updateBattle(battle, 1 / 30); commander.update(1 / 30) }
        expect(battle.killed.player + battle.killed.cpu).toBeGreaterThan(100)
        for (const s of battle.soldiers) if (s.state !== 'dead') expect(isBlocked(battle.grid, s.x, s.y)).toBe(false)
    }, 120000)

    it('魔王軍の工兵は、自軍の砦や陣のそばではなく前線に拠点を築く', () => {
        for (const mode of ['field', 'siege'] as BattleMode[]) {
            const battle = makeBattle('123456', mode)
            if (!battle.squads.some(sq => sq.owner === 'cpu' && sq.type === 'engineer')) continue
            const commander = createCpuCommander(battle)
            orderArmy(battle, 'player', 'hold')
            for (let t = 0; t < 10 && !battle.constructions.some(c => c.owner === 'cpu' && c.kind === 'outpost'); t += 1 / 30) { updateBattle(battle, 1 / 30); commander.update(1 / 30) }
            const outpost = battle.constructions.find(c => c.owner === 'cpu' && c.kind === 'outpost')
            expect(outpost, mode).toBeDefined()
            const fort = battle.forts.find(f => f.owner === 'cpu')!, home = battle.homes.cpu, enemy = battle.homes.player
            expect(Math.hypot(outpost!.center.x - home.x, outpost!.center.y - home.y)).toBeGreaterThan(fortVicinityOf(fort.kind) + 100)
            // 敵本陣の方へ出ている。
            expect(Math.hypot(outpost!.center.x - enemy.x, outpost!.center.y - enemy.y)).toBeLessThan(Math.hypot(home.x - enemy.x, home.y - enemy.y))
        }
    }, 120000)
})

describe('部隊', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    it('すべての兵が同じ兵種の部隊に所属して布陣する', () => {
        const battle = makeBattle('123456')
        const squads = battle.squads.filter(sq => sq.owner === 'player')
        expect(squads).toHaveLength(Object.values(INITIAL_SQUADS).reduce((a, b) => a + b, 0))
        for (const s of battle.soldiers) expect(battle.squadById.get(s.squadId)!.type).toBe(s.type)
    })

    it('隊長が倒れると、最も近い兵が幟を引き継ぐ', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        const leader = battle.byId.get(squad.leaderId)!
        expect(leader.squadId).toBe(squad.id)
        const nearest = battle.members.get(squad.id)!.filter(s => s !== leader)
            .sort((a, b) => Math.hypot(a.x - leader.x, a.y - leader.y) - Math.hypot(b.x - leader.x, b.y - leader.y))[0]!
        leader.hp = 0; leader.state = 'dead'
        run(battle, 1 / 30)
        expect(squad.leaderId).toBe(nearest.id)
    })

    it('数が減って傷ついた魔王軍の歩兵は、劣勢になると部隊を離れて逃げ出し、離れたら逃走として消える', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        const squad = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'infantry')!
        const members = battle.members.get(squad.id)!
        members.filter(s => s.id !== squad.leaderId).slice(0, Math.ceil(members.length * .6)).forEach(s => { s.hp = 0; s.state = 'dead'; s.deathTime = battle.time })
        for (const s of members) if (s.state !== 'dead') s.hp = s.maxHp * .3
        // 近くの他の部隊の魔王軍は退けて、味方の少ない劣勢にする。
        for (const s of battle.soldiers) if (s.owner === 'cpu' && s.squadId !== squad.id && Math.hypot(s.x - squad.center.x, s.y - squad.center.y) < 200) { s.state = 'dead'; s.deathTime = battle.time }
        orderHold(battle, squad.id)
        // 人間軍の歩兵2部隊を、魔王軍の部隊のすぐそばへ寄せて囲ませる。
        const enemies = battle.squads.filter(sq => sq.owner === 'player' && sq.type === 'infantry').slice(0, 2)
        for (const enemy of enemies) {
            for (const s of battle.members.get(enemy.id)!) { s.x = squad.center.x - 30 + (battle.random() - .5) * 30; s.y = squad.center.y + (battle.random() - .5) * 40 }
            orderMove(battle, enemy.id, squad.center)
        }
        const deserters = new Set<number>()
        for (let t = 0; t < 4 && !deserters.size; t += 1 / 30) {
            updateBattle(battle, 1 / 30)
            for (const s of battle.soldiers) if (s.desertion && s.state !== 'dead') deserters.add(s.id)
        }
        expect(deserters.size).toBeGreaterThan(0)
        const deserter = battle.byId.get([...deserters][0]!)!
        expect(deserter.squadId).toBe(-1)
        // 部隊の顔ぶれは次のティックで集計し直される。
        run(battle, 1 / 30)
        expect(battle.members.get(squad.id)).not.toContain(deserter)
        run(battle, 16)
        // 逃げた兵は戦場から消え、撃破ではなく魔王軍の逃走に数えられる。
        for (const id of deserters) expect(battle.byId.has(id)).toBe(false)
        expect(battle.deserted.cpu).toBeGreaterThan(0)
        expect(summarize(battle).cpu.deserted).toBe(battle.deserted.cpu)
        expect(battle.deserted.player).toBe(0)
        expect(battle.soldiers.some(s => s.owner === 'player' && s.desertion)).toBe(false)
    }, 120000)

    it('突撃しても、兵は隊長から離れすぎない', () => {
        const battle = makeBattle('123456')
        const commander = createCpuCommander(battle)
        orderArmy(battle, 'player', 'charge')
        let worst = 0
        // 進軍の間（敵とぶつかって乱戦になる前）を見る。
        for (let t = 0; t < 30 && !battle.winner; t += 1 / 30) {
            updateBattle(battle, 1 / 30); commander.update(1 / 30)
            if (t < 10) continue
            for (const squad of battle.squads) {
                if (squad.owner !== 'player' || squad.order !== 'charge') continue
                const leader = battle.byId.get(squad.leaderId)!
                const radius = cohesionRadius(squad)
                const far = battle.members.get(squad.id)!.filter(s => Math.hypot(s.x - leader.x, s.y - leader.y) > radius * 1.5).length
                worst = Math.max(worst, far / squad.count)
            }
        }
        expect(worst).toBeLessThan(.1)
    }, 120000)

    it('部隊は指定した地点へ移動して構える', () => {
        const battle = makeBattle('424242')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        run(battle, .1)
        leaveCompany(battle, squad)
        const target = { x: squad.center.x + 90, y: squad.center.y + 60 }
        orderMove(battle, squad.id, target)
        // この移動先は登り坂の先にあるので、坂で遅くなる分の時間を見込む。
        run(battle, 35)
        expect(Math.hypot(squad.center.x - target.x, squad.center.y - target.y)).toBeLessThan(20)
        const holding = battle.members.get(squad.id)!.filter(s => s.state === 'hold').length
        expect(holding).toBeGreaterThan(squad.count * .8)
    }, 60000)

    it('陣形を変えて、陣全体を移動できる', () => {
        const battle = makeBattle('777777')
        const centerX = () => {
            const squads = battle.squads.filter(sq => sq.owner === 'player')
            return squads.reduce((sum, sq) => sum + sq.center.x, 0) / squads.length
        }
        const start = centerX()
        setFormation(battle, 'player', 'crane')
        const before = { ...battle.formations.player.anchor }
        moveFormation(battle, 'player', { x: before.x + 120, y: before.y })
        run(battle, 25)
        const squads = battle.squads.filter(sq => sq.owner === 'player')
        expect(centerX()).toBeGreaterThan(start + 40)
        // 補給部隊は陣形を変えても補給任務を続ける
        expect(squads.every(sq => sq.order === (sq.type === 'supply' ? 'support' : 'formation'))).toBe(true)
    }, 60000)

    it('陣が戦場の端にあっても、持ち場は戦場の中に収まり、両翼の部隊も持ち場に着く', () => {
        // この地形では横陣の右翼の外側の騎兵の持ち場が、そのままだと戦場の外に出る。
        const battle = makeBattle('625612')
        orderArmy(battle, 'cpu', 'hold')
        setFormation(battle, 'player', 'line')
        // 9秒ごとに増援が陣に加わって持ち場が組み直されるので、組み直し（9秒）から次の組み直し（18秒）の間で、持ち場に着き終えた頃を見る。
        run(battle, 17.5)
        const inField = (p: { x: number; y: number }) => [p.x, p.y].every(v => v >= PLAYABLE_GRID_MIN * TILE_PX && v <= PLAYABLE_GRID_MAX * TILE_PX)
        const squads = battle.squads.filter(sq => sq.owner === 'player' && sq.order === 'formation')
        for (const squad of squads) expect(inField(squad.anchor), `${squad.type}${squad.number}`).toBe(true)
        // 陣の一番外側の小隊（持ち場が川の中なら兵は岸に並ぶので、陸地に持ち場のある小隊）は、戦場の端で止まらずに持ち場に着いて構える。
        const middleOf = (sq: (typeof squads)[number]) => toWorld(sq.anchor, sq.facing, -squadBlock(sq.type, sq.count).depth / 2, 0)
        const { rx, ry } = axes(battle.formations.player.facing), anchor = battle.formations.player.anchor
        const outer = squads.filter(sq => battle.paths.passable(middleOf(sq).x, middleOf(sq).y))
            .reduce((a, b) => Math.abs((middleOf(b).x - anchor.x) * rx + (middleOf(b).y - anchor.y) * ry) > Math.abs((middleOf(a).x - anchor.x) * rx + (middleOf(a).y - anchor.y) * ry) ? b : a)
        const middle = middleOf(outer)
        expect(Math.hypot(outer.center.x - middle.x, outer.center.y - middle.y), `${outer.type}${outer.number}`).toBeLessThan(15)
    }, 60000)

    it('指定した敵部隊を攻撃しに向かう', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const cavalry = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'cavalry')!
        run(battle, .1)
        leaveCompany(battle, cavalry)
        const target = battle.squads.filter(sq => sq.owner === 'cpu')
            .sort((a, b) => Math.hypot(a.center.x - cavalry.center.x, a.center.y - cavalry.center.y) - Math.hypot(b.center.x - cavalry.center.x, b.center.y - cavalry.center.y))[0]!
        // 地形に左右されないよう、標的の部隊を騎兵から約250px離れた開けた場所へ移しておく。
        const members = battle.members.get(target.id)!
        const spot = (x: number, y: number) => members.map((_, i) => ({ x: x + (i % 8) * 5, y: y + Math.floor(i / 8) * 5 }))
        const clearLine = (x: number, y: number) => Array.from({ length: 50 }, (_, k) => k / 49)
            .every(t => !isBlocked(battle.grid, cavalry.center.x + (x - cavalry.center.x) * t, cavalry.center.y + (y - cavalry.center.y) * t))
        let placed: { x: number; y: number }[] | undefined
        for (let a = 0; a < Math.PI * 2 && !placed; a += Math.PI / 16) {
            const x = cavalry.center.x + Math.cos(a) * 250, y = cavalry.center.y + Math.sin(a) * 250
            const points = spot(x, y)
            if (points.every(p => !isBlocked(battle.grid, p.x, p.y)) && clearLine(x, y)) placed = points
        }
        expect(placed).toBeDefined()
        members.forEach((s, i) => { s.x = placed![i]!.x; s.y = placed![i]!.y })
        run(battle, .1)
        orderHold(battle, target.id)
        orderAttack(battle, cavalry.id, target.id)
        run(battle, 30)
        const alive = battle.squadById.get(target.id)
        // 標的の部隊に損害を与えている（または壊滅させた）
        expect(alive ? alive.count : 0).toBeLessThan(target.size - 2)
        // 標的を倒したら、その場で待機に切り替わる
        expect(cavalry.order).toBe(alive ? 'attack' : 'hold')
    }, 120000)
})

describe('槍兵', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number, each?: () => void) => {
        for (let t = 0; t < seconds; t += 1 / 30) { updateBattle(battle, 1 / 30); each?.() }
    }
    /** 部隊の中心から distance px 先の、まっすぐ行けて周りも開けた地点。 */
    const openSpot = (battle: ReturnType<typeof makeBattle>, from: { x: number; y: number }, distance: number, start = 0) => {
        for (let a = start; a < start + Math.PI * 2; a += Math.PI / 16) {
            const x = from.x + Math.cos(a) * distance, y = from.y + Math.sin(a) * distance
            const line = Array.from({ length: 60 }, (_, k) => k / 59).every(t => !isBlocked(battle.grid, from.x + (x - from.x) * t, from.y + (y - from.y) * t))
            const area = [-40, -20, 0, 20, 40].every(dx => [-40, -20, 0, 20, 40].every(dy => !isBlocked(battle.grid, x + dx, y + dy)))
            if (line && area) return { x, y }
        }
        return undefined
    }
    /** 兵が隊列の持ち場からずれている距離の平均。 */
    const lagOf = (battle: ReturnType<typeof makeBattle>, squadId: number) => {
        const post = battle.posts.get(squadId)!, members = battle.members.get(squadId)!
        return members.reduce((sum, s) => {
            const o = slotOffset('pikeman', members.length, s.slot)
            const p = toWorld(post.anchor, post.facing, o.forward, o.lateral)
            return sum + Math.hypot(p.x - s.x, p.y - s.y)
        }, 0) / members.length
    }

    it('移動中も進む方向を向いた横隊を崩さずに進み、行き先で構える', () => {
        const battle = makeBattle('424242')
        orderArmy(battle, 'cpu', 'hold')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'pikeman')!
        run(battle, 3)
        // 今の向きから横へそれた方向へ動かし、向きを変えながら進ませる。
        const target = openSpot(battle, squad.center, 100, squad.facing + Math.PI / 2)
        expect(target).toBeDefined()
        orderMove(battle, squad.id, target!)
        const heading = Math.atan2(target!.x - squad.center.x, target!.y - squad.center.y)
        let worst = 0, aligned = false
        // 槍兵は足が遅く、この移動先は丘を越えるので、時間を見込む。
        const ordered = battle.time
        run(battle, 70, () => {
            if (!squad.march?.moving) return
            // 回れ右・向きを変えた直後に隊列を組み直す間（2秒）は除く。
            if (battle.time - ordered > 2) worst = Math.max(worst, lagOf(battle, squad.id))
            const post = battle.posts.get(squad.id)!
            if (Math.abs(Math.atan2(Math.sin(post.facing - heading), Math.cos(post.facing - heading))) < .15) aligned = true
        })
        // 隊列の向きが行き先の方へ向き、兵は隊列の持ち場から大きく離れない
        expect(aligned).toBe(true)
        expect(worst).toBeLessThan(4)
        expect(Math.hypot(squad.center.x - target!.x, squad.center.y - target!.y)).toBeLessThan(15)
        const members = battle.members.get(squad.id)!
        expect(members.filter(s => s.state === 'hold').length).toBeGreaterThan(members.length * .8)
    }, 120000)

    it('敵に密着した攻撃は、敵が離れても振り抜くまで小さく保つ', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        const squad = battle.squads.find(q => q.owner === 'player' && q.type === 'pikeman')!
        const pike = battle.byId.get(squad.leaderId)!
        const enemy = battle.soldiers.find(s => s.owner === 'cpu' && s.type === 'infantry')!
        Object.assign(enemy, { x: pike.x + 4, y: pike.y })
        Object.assign(pike, { targetId: enemy.id, thinkTimer: 1, attackTimer: 0 })
        updateBattle(battle, 1 / 30)
        expect(pike.weaponReady).toBeGreaterThan(0)
        expect(pike.weaponReady).toBeLessThan(1)
        expect(pike.swing).toBe(0)
        // 槍を構えて突くまで敵を密着させておく。
        for (let i = 0; i < 20 && !pike.swing; i++) {
            Object.assign(enemy, { x: pike.x + 4, y: pike.y })
            updateBattle(battle, 1 / 30)
        }
        expect(pike.weaponReady).toBe(1)
        expect(pike.swing).toBe(.45)
        expect(pike.crowding).toBeGreaterThanOrEqual(.45)
        const width = pike.crowding
        enemy.x += 20
        updateBattle(battle, 1 / 30)
        expect(pike.crowding).toBe(width)
    })

    it('敵は槍兵の間合いへ踏み込めず、味方は槍兵の隊列をすり抜けられる', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const pike = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'pikeman')!
        const friend = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'infantry')!
        run(battle, 3)
        orderHold(battle, pike.id)
        // 敵の歩兵を槍兵の前へ並べ、槍兵の隊列の向こうへ進ませる。味方の歩兵は槍兵の隊列の中へ。
        const { fx, fy, rx, ry } = axes(pike.facing)
        const front = toWorld(pike.anchor, pike.facing, 25, 0)
        battle.members.get(enemy.id)!.forEach((s, i) => {
            const p = toWorld(front, pike.facing, Math.floor(i / 10) * 5, (i % 10 - 4.5) * 5)
            s.x = p.x; s.y = p.y
        })
        run(battle, .1)
        const anchor = { ...pike.anchor }
        orderMove(battle, enemy.id, toWorld(anchor, pike.facing, -60, 0))
        orderMove(battle, friend.id, pike.center)
        const pikeR = UNIT_STATS.player.pikeman.radius, enemyR = UNIT_STATS.cpu.infantry.radius
        const halfWidth = squadBlock('pikeman', pike.count).width / 2
        let closest = Infinity, passed = 0
        run(battle, 10, () => {
            for (const p of battle.members.get(pike.id) ?? []) for (const e of battle.members.get(enemy.id) ?? []) {
                closest = Math.min(closest, Math.hypot(p.x - e.x, p.y - e.y))
            }
            // 槍兵の隊列の幅の内側で、前列より後ろへ抜けた敵
            for (const e of battle.members.get(enemy.id) ?? []) {
                const forward = (e.x - anchor.x) * fx + (e.y - anchor.y) * fy, lateral = (e.x - anchor.x) * rx + (e.y - anchor.y) * ry
                if (forward < -2 && Math.abs(lateral) < halfWidth - 6) passed++
            }
        })
        expect(passed).toBe(0)
        expect(closest).toBeGreaterThan(pikeR + enemyR + PIKEMAN.wallMargin - 1)
        // 生き残った敵は隊長の幟のもとで戦い続けるので、退かせてから味方の歩兵が槍兵の隊列の中に収まるのを見る。
        // 隊長は兵が付いて来られるよう抑えて歩き、川を渡って戻る兵もいるので、時間を見込む。
        if (battle.squadById.has(enemy.id)) orderRetreat(battle, enemy.id)
        run(battle, 30)
        expect(Math.hypot(friend.center.x - pike.center.x, friend.center.y - pike.center.y)).toBeLessThan(20)
    }, 120000)
})

describe('矢と補給', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    it('弓兵は矢を消費し、尽きたら部隊ごと自陣へ戻って補給する', () => {
        const battle = makeBattle('123456')
        const archers = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'archer')!
        run(battle, .1)
        // 矢をほぼ使い切った状態にする
        battle.members.get(archers.id)!.forEach(s => { s.arrows = 0 })
        run(battle, .1)
        expect(archers.order).toBe('resupply')
        run(battle, 60)
        // 自陣で9割以上が満タンになり、陣形に戻っている
        expect(archers.order).toBe('formation')
        const members = battle.members.get(archers.id)!
        expect(members.filter(s => s.arrows > ARROWS_PER_ARCHER - 1).length).toBeGreaterThanOrEqual(members.length * .9)
    }, 120000)

    it('構えた弓兵は、射程の端の敵にも射続ける', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const archers = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'archer')!
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'infantry')!
        run(battle, 3)
        orderHold(battle, archers.id)
        // 敵の歩兵を、弓兵の隊長から射程の8割ほど前に並べて構えさせる（歩兵の視界の外なので向かって来ない）。
        const leader = battle.byId.get(archers.leaderId)!
        const front = toWorld(leader, archers.facing, UNIT_STATS.player.archer.range * .8, 0)
        battle.members.get(enemy.id)!.forEach((s, i) => {
            const p = toWorld(front, archers.facing, Math.floor(i / 10) * 5, (i % 10 - 4.5) * 5)
            s.x = p.x; s.y = p.y
        })
        run(battle, .1)
        orderHold(battle, enemy.id)
        const before = new Map(battle.members.get(archers.id)!.map(s => [s.id, s.arrows]))
        let launch: typeof battle.arrows[number] | undefined
        for (let t = 0; t < 8; t += 1 / 30) {
            updateBattle(battle, 1 / 30)
            launch ??= battle.arrows.find(a => a.release && before.has(a.release.id))
        }
        expect(launch?.release?.aim).toBeGreaterThan(0)
        expect(launch?.fromZ).toBe(5.2)
        expect(launch?.fromX).toBeCloseTo(launch!.release!.x + Math.sin(launch!.release!.heading) * 1.6)
        const members = battle.members.get(archers.id)!
        const shooters = members.filter(s => s.arrows < before.get(s.id)! - 2).length
        expect(shooters).toBeGreaterThan(members.length * .7)
    }, 120000)

    for (const type of ['infantry', 'pikeman'] as const) it(`${type === 'infantry' ? '歩兵' : '槍兵'}は正面から飛んできた矢を盾で受け、背後からの矢はそのまま受ける`, () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        run(battle, 8)
        // 持ち場に着いて向きが変わらなくなった兵を選ぶ。
        const headings = new Map(battle.soldiers.map(s => [s.id, s.heading]))
        run(battle, .2)
        const soldier = battle.soldiers.find(s => s.owner === 'cpu' && s.type === type && s.state !== 'dead' && s.heading === headings.get(s.id))!
        expect(soldier).toBeDefined()
        // 兵の向いている方向（front）または真後ろ（back）50px から放たれた矢を、兵の足元に着弾させる。
        const hit = (side: 'front' | 'back') => {
            soldier.hp = 1000
            const sign = side === 'front' ? 1 : -1
            const fromX = soldier.x + Math.sin(soldier.heading) * 50 * sign, fromY = soldier.y + Math.cos(soldier.heading) * 50 * sign
            battle.arrows.push({
                owner: 'player', fromX, fromY, fromZ: 5, peak: 10, toX: soldier.x, toY: soldier.y,
                targetId: soldier.id, constructionId: -1, blocked: false, damage: 10, time: 0, duration: 0,
            })
            updateBattle(battle, 1 / 30)
            expect(soldier.impact?.front).toBeCloseTo(sign, 4)
            expect(soldier.impact?.side).toBeCloseTo(0, 4)
            expect(soldier.impact?.shield).toBe(side === 'front')
            expect(soldier.impact?.time).toBe(battle.time)
            return 1000 - soldier.hp
        }
        const front = hit('front'), back = hit('back')
        expect(back).toBeGreaterThan(0)
        expect(front / back).toBeCloseTo(SHIELD.damageTaken, 5)
    }, 120000)

    it('補給を終えたら補給前の指示に戻る', () => {
        const battle = makeBattle('424242')
        const archers = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'archer')!
        run(battle, .1)
        const target = { x: archers.center.x + 60, y: archers.center.y }
        orderMove(battle, archers.id, target)
        battle.members.get(archers.id)!.forEach(s => { s.arrows = 5 })
        const anchor = { ...archers.anchor }
        orderResupply(battle, archers.id)
        expect(archers.order).toBe('resupply')
        runUntil(battle, 90, () => archers.order !== 'resupply')
        expect(archers.order).toBe('move')
        expect(archers.anchor).toEqual(anchor)
        expect(battle.members.get(archers.id)!.every(s => s.arrows === s.maxArrows)).toBe(true)
    }, 120000)

    it('補給部隊が前線の弓兵に矢を届ける', () => {
        const battle = makeBattle('777777')
        orderArmy(battle, 'cpu', 'hold')
        const archers = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'archer')!
        const supplies = battle.squads.filter(sq => sq.owner === 'player' && sq.type === 'supply')
        expect(supplies.length).toBeGreaterThan(0)
        expect(supplies.every(sq => sq.order === 'support')).toBe(true)
        run(battle, .1)
        // 半分だけ矢が減った状態（自陣へ戻る基準には届かない）
        battle.members.get(archers.id)!.forEach(s => { s.arrows = ARROWS_PER_ARCHER / 2 })
        const arrows = () => battle.members.get(archers.id)!.reduce((n, s) => n + s.arrows, 0)
        const before = arrows()
        runUntil(battle, 60, () => archers.order === 'resupply' || arrows() > before + 200)
        expect(archers.order).not.toBe('resupply')
        expect(arrows()).toBeGreaterThan(before + 200)
        // 複数の補給部隊のうち、先に着いた小隊が矢を渡す。
        expect(battle.soldiers.some(s => s.type === 'supply' && s.task === 'deliver')).toBe(true)
        expect(supplies.some(sq => sq.servingId === archers.id && sq.supplies < sq.maxSupplies)).toBe(true)
    }, 120000)

})

describe('部隊の体力', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    it('移動で体力を使い、疲れると足が遅くなる', () => {
        const battle = makeBattle('424242')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        run(battle, .1)
        const start = squad.stamina
        orderMove(battle, squad.id, { x: squad.center.x + 120, y: squad.center.y })
        run(battle, 8)
        expect(squad.stamina).toBeLessThan(start)
        expect(staminaFactor(squad)).toBe(1)
        const member = battle.members.get(squad.id)![0]!
        expect(member.tired).toBe(false)
        squad.stamina = 0
        expect(staminaFactor(squad)).toBeCloseTo(STAMINA.minFactor)
        updateBattle(battle, 1 / 30)
        expect(member.tired).toBe(true)
        squad.stamina = STAMINA.max
        updateBattle(battle, 1 / 30)
        expect(member.tired).toBe(false)
    }, 60000)

    it('体力が尽きかけたら自陣へ戻って回復し、元の指示に戻る', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        run(battle, .1)
        squad.stamina = STAMINA.returnBelow - 1
        run(battle, .1)
        expect(squad.order).toBe('resupply')
        // 元の指示に戻った時点の体力を見る（陣へ戻る道のりでまた減るため）。
        runUntil(battle, 90, () => squad.order !== 'resupply')
        expect(squad.order).toBe('formation')
        expect(squad.stamina).toBeGreaterThan(STAMINA.max - 5)
    }, 120000)

    it('補給部隊は回数を使い切ったら自陣へ戻り、回数を積み直す', () => {
        const battle = makeBattle('777777')
        orderArmy(battle, 'cpu', 'hold')
        const supply = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'supply')!
        const tired = battle.squads.filter(sq => sq.owner === 'player' && sq.type === 'infantry').slice(0, 2)
        run(battle, .1)
        // 補給は残り1回。疲れた部隊が2つあるので、1つ補給したら戻るしかない。
        supply.supplies = 1
        for (const sq of tired) sq.stamina = 30
        // 補給を受けた部隊は体力が戻る（その後また動けば減るので、40秒のうちに戻ったかを見る）
        let rested = false, returned = false
        for (let t = 0; t < 130 && !(rested && returned); t += 1) {
            run(battle, 1)
            rested ||= tired.some(sq => sq.stamina > 95)
            returned ||= supply.order === 'resupply'
        }
        expect(rested).toBe(true)
        expect(returned).toBe(true)
        for (let t = 0; t < 90 && supply.order === 'resupply'; t += 1) run(battle, 1)
        expect(supply.order).toBe('support')
        expect(supply.supplies).toBe(SUPPLY_CHARGES)
    }, 240000)
})

describe('工兵の建設物', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }
    const engineers = (battle: ReturnType<typeof makeBattle>) => battle.squads.filter(sq => sq.owner === 'player' && sq.type === 'engineer')
    const blockedCells = (battle: ReturnType<typeof makeBattle>, cells: { gx: number; gy: number }[]) => cells.map(c => isBlocked(battle.grid, c.gx * TILE_PX, c.gy * TILE_PX))

    it('工兵がバリケードを建てると通れなくなり、壊されると元に戻る', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [engineer] = engineers(battle)
        run(battle, .1)
        leaveCompany(battle, engineer!)
        expect(orderConstruct(battle, engineer!.id, 'barricade', { x: engineer!.center.x + 80, y: engineer!.center.y })).toBe(true)
        const site = battle.constructions[0]!
        expect(site.walls).toHaveLength(5)
        // 建設中はまだ通れる
        run(battle, 5)
        expect(site.complete).toBe(false)
        expect(blockedCells(battle, site.walls).some(Boolean)).toBe(false)
        for (let t = 0; t < 90 && !site.complete; t += 5) run(battle, 5)
        expect(site.complete).toBe(true)
        expect(blockedCells(battle, site.walls).every(Boolean)).toBe(true)
        // 建て終えた工兵はその場で構える
        run(battle, .1)
        expect(engineer!.order).toBe('hold')
        // 敵の工兵が壊しに来る（守り手のいない場所へ移しておく）
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'engineer')!
        leaveCompany(battle, enemy)
        for (const s of battle.soldiers) if (s.owner === 'player') { s.state = 'dead'; s.deathTime = battle.time }
        battle.members.get(enemy.id)!.forEach((s, i) => { s.x = site.center.x + 30 + (i % 6) * 5; s.y = site.center.y + Math.floor(i / 6) * 5 - 10 })
        run(battle, .1)
        orderDemolish(battle, enemy.id, site.id)
        for (let t = 0; t < 120 && battle.constructionById.has(site.id); t += 5) run(battle, 5)
        expect(battle.constructionById.has(site.id)).toBe(false)
        expect(blockedCells(battle, site.walls).some(Boolean)).toBe(false)
    }, 240000)

    describe('壁で分断された隊員', () => {
        /** 歩兵の小隊だけを残して、隊長を砦の裏の外に、4割の隊員を裏の壁の内側に置く。 */
        const splitSquad = (seal: boolean) => {
            const battle = makeBattle('123456')
            orderArmy(battle, 'cpu', 'hold')
            const fort = battle.forts.find(f => f.owner === 'player')!
            const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
            leaveCompany(battle, squad)
            for (const s of battle.soldiers) if (s.owner === 'player' && s.squadId !== squad.id) { s.state = 'dead'; s.deathTime = battle.time }
            run(battle, .1)
            const cell = (lx: number, ly: number) => { const c = localToGrid(fort, lx, ly); return { x: c.gx * TILE_PX, y: c.gy * TILE_PX } }
            if (seal) {
                // 門をすべてふさいで、砦の中を閉じ込める。
                const gates = ([[5, 0], [6, 0], [5, 15], [6, 15], [11, 7], [11, 8]] as const).map(([lx, ly]) => localToGrid(fort, lx, ly))
                for (const c of gates) setConstructionTile(battle.grid, c.gx, c.gy, TILE.WALL)
                battle.paths.refresh(gates)
            }
            const leader = battle.byId.get(squad.leaderId)!
            const cut = battle.members.get(squad.id)!.filter((s, i) => s !== leader && i % 5 < 2)
            battle.members.get(squad.id)!.forEach((s, i) => {
                const at = cut.includes(s) ? cell(1, 7) : cell(-2, 8)
                s.x = at.x + (i % 6) * 3 - 8; s.y = at.y + Math.floor(i / 6) * 3 - 8; s.path = []; s.pathGoal = ''
            })
            const target = cell(-2, 40)
            orderMove(battle, squad.id, target)
            return { battle, squad, leader, cut, target }
        }

        it('門へ回れる隊員は回り道で合流し、小隊は行き先へ着く', () => {
            const { battle, squad, leader, cut, target } = splitSquad(false)
            run(battle, 120)
            expect(Math.hypot(leader.x - target.x, leader.y - target.y)).toBeLessThan(60)
            const radius = cohesionRadius(squad)
            expect(cut.filter(s => Math.hypot(s.x - leader.x, s.y - leader.y) > radius).length).toBe(0)
        }, 240000)

        it('閉じ込められた隊員は柵をすり抜けて合流し、次の指示にも従う', () => {
            const { battle, squad, leader, cut, target } = splitSquad(true)
            run(battle, 120)
            expect(Math.hypot(leader.x - target.x, leader.y - target.y)).toBeLessThan(60)
            const radius = cohesionRadius(squad)
            expect(cut.filter(s => Math.hypot(s.x - leader.x, s.y - leader.y) > radius).length).toBe(0)
            expect(cut.every(s => !s.slip)).toBe(true)
            const next = { x: target.x, y: target.y - 150 }
            orderMove(battle, squad.id, next)
            const before = Math.hypot(leader.x - next.x, leader.y - next.y)
            run(battle, 20)
            expect(Math.hypot(leader.x - next.x, leader.y - next.y)).toBeLessThan(before - 40)
        }, 240000)
    })

    it('工兵は隊長に付いて現場へ向かい、隊長も作業地点まで来る', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [engineer] = engineers(battle)
        // 立っている味方の隊列に押されないよう、工兵だけにする
        for (const s of battle.soldiers) if (s.owner === 'player' && s.squadId !== engineer!.id) { s.state = 'dead'; s.deathTime = battle.time }
        run(battle, .1)
        expect(orderConstruct(battle, engineer!.id, 'barricade', toWorld(engineer!.center, engineer!.facing, 150, 0))).toBe(true)
        const site = battle.constructions[0]!
        const radius = cohesionRadius(engineer!)
        const leader = battle.byId.get(engineer!.leaderId)!
        const members = battle.members.get(engineer!.id)!
        const spot = site.workPoints[leader.slot % site.workPoints.length]!
        const toSpot = () => Math.hypot(spot.x - leader.x, spot.y - leader.y)
        // 隊長が現場の近くに着くまで、兵は隊長から離れすぎない
        for (let t = 0; t < 120 && toSpot() >= radius * 1.5; t += 1 / 30) {
            updateBattle(battle, 1 / 30)
            const far = members.filter(s => Math.hypot(s.x - leader.x, s.y - leader.y) > radius * 1.5).length
            expect(far).toBeLessThanOrEqual(members.length * .25)
        }
        expect(toSpot()).toBeLessThan(radius * 1.5)
        // 着いたら隊長も作業地点まで進み、建て終える
        let sawBuild = false
        let closest = toSpot()
        for (let t = 0; t < 120 && !site.complete; t += 1) {
            run(battle, 1)
            sawBuild ||= battle.soldiers.some(s => s.type === 'engineer' && s.task === 'build')
            closest = Math.min(closest, toSpot())
        }
        expect(site.complete).toBe(true)
        expect(sawBuild).toBe(true)
        expect(closest).toBeLessThan(5)
    }, 240000)

    it('工兵が川に橋を架けると速く渡れるようになり、壊れると橋の上の兵は川に落ちる', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [first, second] = engineers(battle)
        run(battle, .1)
        for (const squad of [first!, second!]) leaveCompany(battle, squad)
        const river = riverSpot(battle, first!.center)
        expect(getPlayableTile(battle.grid, Math.round(river.x / TILE_PX), Math.round(river.y / TILE_PX))).toBe(TILE.WATER)
        expect(orderConstruct(battle, first!.id, 'bridge', river)).toBe(true)
        const site = battle.constructions[0]!
        orderBuild(battle, second!.id, site.id)
        const [a] = site.ends as [{ x: number; y: number }, { x: number; y: number }]
        // 橋の床のマスの移動コスト（川は徒歩で歩いて渡る遅さ、橋は1）
        const deckCost = () => site.deck.map(c => getTileCost(battle.grid, c.gx, c.gy))
        expect(deckCost().every(c => c === 1 / WATER_SPEED.foot)).toBe(true)
        // 長さ5マス・幅2マスの橋は、工兵2部隊でおよそ1分かかる
        run(battle, 20)
        expect(site.complete).toBe(false)
        for (let t = 0; t < 120 && !site.complete; t += 5) run(battle, 5)
        expect(site.complete).toBe(true)
        expect(deckCost().every(c => c === 1)).toBe(true)
        // 橋の上にいた兵は、橋が壊れると川に落ちる
        const infantry = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        leaveCompany(battle, infantry)
        orderMove(battle, infantry.id, site.center)
        run(battle, 40)
        const deck = new Set(site.deck.map(c => `${c.gx},${c.gy}`))
        const onDeck = () => battle.members.get(infantry.id)!.filter(s => deck.has(`${Math.round(s.x / TILE_PX)},${Math.round(s.y / TILE_PX)}`))
        expect(onDeck().length).toBeGreaterThan(5)
        site.hp = 1
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'archer')!
        leaveCompany(battle, enemy)
        // 弓兵を置く場所の近くに陣取る自軍の兵（橋へ向かった歩兵を除く）は取り除き、弓兵が橋を狙えるようにする。
        for (const s of battle.soldiers) {
            if (s.owner === 'player' && s.squadId !== infantry.id && Math.hypot(s.x - a.x, s.y - (a.y - 80)) < 120) { s.state = 'dead'; s.deathTime = battle.time }
        }
        battle.members.get(enemy.id)!.forEach((s, i) => { s.x = a.x + (i % 6) * 5 - 15; s.y = a.y - 60 - Math.floor(i / 6) * 5 })
        run(battle, .1)
        orderDemolish(battle, enemy.id, site.id)
        let standing: ReturnType<typeof onDeck> = []
        for (let t = 0; t < 30 && battle.constructionById.has(site.id); t += 1 / 30) { standing = onDeck(); run(battle, 1 / 30) }
        expect(battle.constructionById.has(site.id)).toBe(false)
        expect(standing.some(s => s.state === 'dead')).toBe(true)
        // 崩れたときに橋の上にいた兵は落ちて倒れる（直前に橋から降りた兵は無事）。
        expect(onDeck().every(s => s.state === 'dead')).toBe(true)
        expect(deckCost().every(c => c === 1 / WATER_SPEED.foot)).toBe(true)
    }, 240000)

    describe('進み具合が0%のまま工兵がいなくなった建設物', () => {
        /** 工兵1部隊に拠点を置かせる（ほかの工兵は建設を手伝わないよう、持ち場へ移動させておく）。 */
        const placeOutpost = () => {
            const battle = makeBattle('777777')
            orderArmy(battle, 'cpu', 'hold')
            const [builder, ...others] = engineers(battle)
            run(battle, .1)
            for (const squad of [builder!, ...others]) leaveCompany(battle, squad)
            for (const squad of others) orderMove(battle, squad.id, squad.center)
            const point = outpostSpot(battle, builder!.center)
            expect(orderConstruct(battle, builder!.id, 'outpost', point)).toBe(true)
            return { battle, builder: builder!, site: battle.constructions[0]! }
        }

        it('手付かずのものは、工兵が別の指示を受けると消える', () => {
            const { battle, builder, site } = placeOutpost()
            run(battle, .1)
            expect(battle.constructionById.has(site.id)).toBe(true)
            orderMove(battle, builder.id, builder.center)
            run(battle, .1)
            expect(battle.constructionById.has(site.id)).toBe(false)
        })

        it('作業が始まっていても表示が0%のうちなら消え、1%以上なら残る', () => {
            const started = placeOutpost()
            started.site.progress = .009
            orderMove(started.battle, started.builder.id, started.builder.center)
            run(started.battle, .1)
            expect(started.battle.constructionById.has(started.site.id)).toBe(false)

            const advanced = placeOutpost()
            advanced.site.progress = .01
            orderMove(advanced.battle, advanced.builder.id, advanced.builder.center)
            run(advanced.battle, .1)
            expect(advanced.battle.constructionById.has(advanced.site.id)).toBe(true)
        })

        it('工兵が補給に戻っている間は残り、補給中に別の指示を受けると消える', () => {
            const { battle, builder, site } = placeOutpost()
            // 体力を減らして、補給がすぐには終わらないようにする
            builder.stamina = 0
            orderResupply(battle, builder.id)
            run(battle, .1)
            expect(builder.order).toBe('resupply')
            expect(battle.constructionById.has(site.id)).toBe(true)
            orderMove(battle, builder.id, builder.center)
            builder.stamina = STAMINA.max
            run(battle, .1)
            expect(battle.constructionById.has(site.id)).toBe(false)
        })
    })

    it('拠点は時間をかけて建ち、完成すると補給に戻る部隊が拠点で補給する', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [first, second] = engineers(battle)
        run(battle, .1)
        for (const squad of [first!, second!]) leaveCompany(battle, squad)
        // 工兵のすぐ前は山のふもとなので、少し南の平地に建てる
        const point = outpostSpot(battle, first!.center)
        const plan = previewConstruction(battle, 'player', 'outpost', point)
        expect(plan.valid).toBe(true)
        // 拠点は5×5マス（砦の12×16マスより小さい）。外周の柵に四方の門がある
        expect(plan.area).toHaveLength(25)
        expect(plan.walls).toHaveLength(12)
        expect(orderConstruct(battle, first!.id, 'outpost', point)).toBe(true)
        const site = battle.constructions[0]!
        orderBuild(battle, second!.id, site.id)
        // 工兵2部隊（60人）でも30秒では建たない
        run(battle, 30)
        expect(site.complete).toBe(false)
        expect(site.progress).toBeGreaterThan(.3)
        for (let t = 0; t < 120 && !site.complete; t += 5) run(battle, 5)
        expect(site.complete).toBe(true)
        expect(site.work).toBe(CONSTRUCTION.outpost.work)
        // 拠点の近くで矢が尽きた弓兵は、砦ではなく拠点で補給して元の指示に戻る
        const archers = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'archer')!
        leaveCompany(battle, archers)
        const station = { x: site.center.x + 150, y: site.center.y + 40 }
        orderMove(battle, archers.id, station)
        for (let t = 0; t < 60 && Math.hypot(archers.center.x - station.x, archers.center.y - station.y) > 30; t += 1) run(battle, 1)
        battle.members.get(archers.id)!.forEach(s => { s.arrows = 0 })
        run(battle, .1)
        expect(archers.order).toBe('resupply')
        expect(archers.depotId).toBe(site.id)
        // 補給の間、砦の補給を受けられる距離には入らない。
        const home = battle.forts.find(f => f.owner === 'player')!
        let nearest = Infinity
        // 弓兵は山のふもとを列になって回り込むので、揃うまでに1分以上かかる。
        for (let t = 0; t < 120 && archers.order === 'resupply'; t += 1) {
            run(battle, 1)
            nearest = Math.min(nearest, Math.hypot(archers.center.x - home.x, archers.center.y - home.y))
        }
        expect(archers.order).toBe('move')
        expect(nearest).toBeGreaterThan(FORT_REFILL_RANGE)
    }, 240000)

    it('敵の工兵がいない拠点は、工兵が占領して自軍の拠点にできる', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [first] = engineers(battle)
        run(battle, .1)
        leaveCompany(battle, first!)
        const point = outpostSpot(battle, first!.center)
        expect(orderConstruct(battle, first!.id, 'outpost', point)).toBe(true)
        const site = battle.constructions[0]!
        // 建設は別の試験で見るので、仕上げだけを工兵にさせる
        site.progress = .999
        for (let t = 0; t < 60 && !site.complete; t += 1) run(battle, 1)
        expect(site.complete).toBe(true)
        // 魔王軍の工兵を拠点のそばへ移す。拠点に人間軍の工兵がいる間は占領できない
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'engineer')!
        leaveCompany(battle, enemy)
        battle.members.get(enemy.id)!.forEach((s, i) => { s.x = site.center.x + 70 + (i % 6) * 5; s.y = site.center.y + Math.floor(i / 6) * 5 - 10 })
        orderMove(battle, first!.id, site.center)
        for (let t = 0; t < 30 && Math.hypot(first!.center.x - site.center.x, first!.center.y - site.center.y) > 20; t += 1) run(battle, 1)
        expect(canOccupy(battle, 'cpu', site)).toBe(false)
        orderOccupy(battle, enemy.id, site.id)
        expect(enemy.order).not.toBe('occupy')
        // 人間軍の兵がいなくなれば占領でき、終えると拠点は魔王軍のものになる
        for (const s of battle.soldiers) if (s.owner === 'player') { s.state = 'dead'; s.deathTime = battle.time }
        run(battle, .1)
        expect(canOccupy(battle, 'cpu', site)).toBe(true)
        orderOccupy(battle, enemy.id, site.id)
        expect(enemy.order).toBe('occupy')
        // 人間軍の援軍が来て邪魔をしないよう、来るたびに取り除く
        const clear = () => { for (const s of battle.soldiers) if (s.owner === 'player' && s.state !== 'dead') { s.state = 'dead'; s.deathTime = battle.time } }
        for (let t = 0; t < 15; t += 1) { clear(); run(battle, 1) }
        expect(site.owner).toBe('player')
        expect(site.occupation).toBeGreaterThan(0)
        for (let t = 0; t < 120 && site.owner === 'player'; t += 1) { clear(); run(battle, 1) }
        expect(site.owner).toBe('cpu')
        expect(site.occupation).toBe(0)
        // 拠点は壊さずにそのまま使う
        expect(battle.constructionById.has(site.id)).toBe(true)
        expect(blockedCells(battle, site.walls).every(Boolean)).toBe(true)
        run(battle, .1)
        expect(['hold', 'build']).toContain(enemy.order)
    }, 240000)

    it('工兵は歩兵の3倍の速さで建設物を解体する', () => {
        const battle = makeBattle('123456')
        orderArmy(battle, 'cpu', 'hold')
        const [engineer] = engineers(battle)
        run(battle, .1)
        leaveCompany(battle, engineer!)
        expect(orderConstruct(battle, engineer!.id, 'barricade', { x: engineer!.center.x + 80, y: engineer!.center.y })).toBe(true)
        const site = battle.constructions[0]!
        // 解体の速さを比べるため、壊れないほど丈夫にしておく
        site.progress = .999
        for (let t = 0; t < 60 && !site.complete; t += 1) run(battle, 1)
        expect(site.complete).toBe(true)
        site.maxHp = site.hp = 1e9
        // 解体の途中で増援に倒されて人数が変わらないよう、砦の予備兵もなくしておく
        for (const fort of battle.forts) if (fort.owner === 'player') fort.reserves = 0
        for (const s of battle.soldiers) if (s.owner === 'player') { s.state = 'dead'; s.deathTime = battle.time }
        /** 魔王軍の小隊1人あたり、1秒で壊す耐久。 */
        const rate = (type: UnitType) => {
            const squad = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === type && sq.order !== 'demolish')!
            leaveCompany(battle, squad)
            battle.members.get(squad.id)!.forEach((s, i) => { s.x = site.center.x + 30 + (i % 6) * 5; s.y = site.center.y + Math.floor(i / 6) * 5 - 10 })
            run(battle, .1)
            orderDemolish(battle, squad.id, site.id)
            run(battle, 10)
            site.maxHp = site.hp = 1e9
            run(battle, 20)
            if (type === 'engineer') expect(battle.members.get(squad.id)!.some(s => s.task === 'demolish')).toBe(true)
            const lost = 1e9 - site.hp
            const count = squad.count
            for (const s of battle.members.get(squad.id)!) { s.state = 'dead'; s.deathTime = battle.time }
            return lost / 20 / count
        }
        const infantry = rate('infantry'), engineerRate = rate('engineer')
        expect(engineerRate / infantry).toBeGreaterThan(2.4)
        // 人数の多い歩兵は混み合うので、比は地形によって3より少し大きく出る
        expect(engineerRate / infantry).toBeLessThan(4.2)
    }, 240000)

    it('建設物は他の建設物や砦・川と重ねて置けない', () => {
        const battle = makeBattle('777777')
        const [engineer] = engineers(battle)
        const home = battle.forts.find(f => f.owner === 'player')!
        expect(previewConstruction(battle, 'player', 'outpost', home).valid).toBe(false)
        expect(previewConstruction(battle, 'player', 'outpost', riverSpot(battle, engineer!.center)).valid).toBe(false)
        expect(previewConstruction(battle, 'player', 'bridge', { x: engineer!.center.x, y: engineer!.center.y }).valid).toBe(false)
        const point = outpostSpot(battle, engineer!.center)
        expect(orderConstruct(battle, engineer!.id, 'outpost', point)).toBe(true)
        expect(previewConstruction(battle, 'player', 'barricade', point).valid).toBe(false)
    })

    it('拠点は山や、敷地の高低差が大きい場所には建てられない', () => {
        const battle = makeBattle('777777')
        const reasons = new Set<string>()
        for (let gy = PLAYABLE_GRID_MIN + 3; gy < PLAYABLE_GRID_MAX - 3; gy++) for (let gx = PLAYABLE_GRID_MIN + 3; gx < PLAYABLE_GRID_MAX - 3; gx++) {
            const plan = previewConstruction(battle, 'player', 'outpost', { x: gx * TILE_PX, y: gy * TILE_PX })
            reasons.add(plan.reason)
            if (!plan.valid) continue
            // 建てられる敷地は山を含まず、高低差も小さい
            expect(plan.area.every(c => {
                const tile = getPlayableTile(battle.grid, c.gx, c.gy)
                return tile !== TILE.MOUNTAIN && (tile < TILE_VARIANT.LOW_MOUNTAIN_MIN || tile > TILE_VARIANT.HIGH_MOUNTAIN_MAX)
            })).toBe(true)
            const heights = plan.area.map(c => getCellHeight(battle.grid, c.gx, c.gy))
            expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(OUTPOST_MAX_RISE)
        }
        expect(reasons.has('山には建てられません')).toBe(true)
        expect(reasons.has('高低差が大きすぎます')).toBe(true)
        expect(reasons.has('')).toBe(true)
    })

    it('魔王軍の工兵は、近くの人間軍の工兵がいない拠点を占領しに行く', () => {
        const battle = makeBattle('123456')
        const [engineer] = engineers(battle)
        run(battle, .1)
        leaveCompany(battle, engineer!)
        const point = outpostSpot(battle, engineer!.center)
        expect(orderConstruct(battle, engineer!.id, 'outpost', point)).toBe(true)
        const site = battle.constructions[0]!
        site.progress = .999
        for (let t = 0; t < 60 && !site.complete; t += 1) run(battle, 1)
        expect(site.complete).toBe(true)
        for (const s of battle.soldiers) if (s.owner === 'player') { s.state = 'dead'; s.deathTime = battle.time }
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'engineer')!
        leaveCompany(battle, enemy)
        battle.members.get(enemy.id)!.forEach((s, i) => { s.x = site.center.x + 120 + (i % 6) * 5; s.y = site.center.y + Math.floor(i / 6) * 5 - 10 })
        // 視界が計算し直されて、魔王軍が拠点を見つけるまで待つ
        run(battle, .5)
        const commander = createCpuCommander(battle)
        commander.update(1 / 30)
        expect(enemy.order).toBe('occupy')
        expect(enemy.constructionId).toBe(site.id)
    }, 60000)

    it('魔王軍の工兵は拠点を築く', () => {
        const battle = makeBattle('424242')
        const commander = createCpuCommander(battle)
        for (let t = 0; t < 10; t += 1 / 30) { updateBattle(battle, 1 / 30); commander.update(1 / 30) }
        expect(battle.constructions.some(c => c.owner === 'cpu' && c.kind === 'outpost')).toBe(true)
    }, 60000)
})

describe('攻城戦・防衛戦', () => {
    const cases: [BattleMode, 'player' | 'cpu'][] = [['siege', 'cpu'], ['defense', 'player']]
    for (const [mode, defender] of cases) {
        const attacker = defender === 'player' ? 'cpu' : 'player'
        for (const seed of ['123456', '777777', '424242', '851651', '512108', '999999']) {
            it(`${mode}: 守り手だけが砦を持ち、攻め手は砦から離れて布陣する（SEED ${seed}）`, () => {
                const battle = makeBattle(seed, mode)
                expect(battle.forts.map(f => f.owner)).toEqual([defender])
                const fort = battle.forts[0]!
                expect(fort.kind).toBe('castle')
                for (const p of fort.assaultPoints) expect(isBlocked(battle.grid, p.x, p.y)).toBe(false)
                const anchor = battle.formations[attacker].anchor
                const distance = Math.hypot(anchor.x - fort.x, anchor.y - fort.y)
                expect(distance).toBeGreaterThan(m(DIMENSIONS.siegeDeploy))
                expect(distance).toBeLessThan(m(DIMENSIONS.siegeDeploy + 300))
                // 攻め手は砦の方を向く。
                expect(Math.sign(Math.sin(battle.formations[attacker].facing))).toBe(-fort.front)
                const total = (Object.keys(SIEGE_ATTACKER_SQUADS) as UnitType[]).reduce((sum, type) => sum + SIEGE_ATTACKER_SQUADS[type] * SQUAD_SIZE[type], 0)
                const summary = summarize(battle)
                expect(summary[attacker].total).toBe(total)
                expect(summary[attacker].hasFort).toBe(false)
                expect(summary[defender].hasFort).toBe(true)
                // 攻め手の兵は砦まで歩いて行ける。
                const camp = battle.homes[attacker]
                const path = findPath(battle.grid, camp.x, camp.y, fort.assaultPoints[0]!.x, fort.assaultPoints[0]!.y)
                expect(routeIsClear(battle, path)).toBe(true)
            })
        }

        it(`${mode}: 攻め手は全滅で、守り手は砦の陥落で敗北する`, () => {
            const wiped = makeBattle('424242', mode)
            for (const s of wiped.soldiers) if (s.owner === attacker) s.hp = -1, s.state = 'dead'
            updateBattle(wiped, .1)
            updateBattle(wiped, .1)
            expect(wiped.winner).toBe(defender)
            const fallen = makeBattle('424242', mode)
            fallen.forts[0]!.hp = 0
            updateBattle(fallen, .1)
            expect(fallen.winner).toBe(attacker)
        })

        it(`${mode}: 指揮官つきで戦闘を進めても破綻しない`, () => {
            const battle = makeBattle('777777', mode)
            const commander = createCpuCommander(battle)
            orderArmy(battle, 'player', mode === 'siege' ? 'charge' : 'hold')
            for (let t = 0; t < 40; t += .1) { updateBattle(battle, .1); commander.update(.1) }
            const summary = summarize(battle)
            expect(summary.player.total + summary.cpu.total).toBeGreaterThan(0)
            // 退却した攻め手は野営地へ戻る。
            const squad = battle.squads.find(sq => sq.owner === attacker && sq.type === 'infantry')
            if (squad) {
                orderRetreat(battle, squad.id)
                for (let t = 0; t < 5; t += .1) updateBattle(battle, .1)
                expect(squad.order === 'retreat' || squad.order === 'hold').toBe(true)
            }
        }, 120000)
    }
})

describe('川', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    it('槍兵の隊列は、兵を岸に残して川の中で這うことなく、兵ごと川を渡る', () => {
        const battle = makeBattle('abc')
        orderArmy(battle, 'cpu', 'hold')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'pikeman')!
        leaveCompany(battle, squad)
        for (const s of battle.soldiers) if (s.owner === 'player' && s.squadId !== squad.id) { s.state = 'dead'; s.deathTime = battle.time }
        run(battle, .2)
        // いちばん近い川を、橋を架けられる岸から岸へまっすぐ横切らせる（川の中で向きを変えると、外側の兵を待って隊列が緩む）。
        const ends = previewConstruction(battle, 'player', 'bridge', riverSpot(battle, squad.center)).ends as [{ x: number; y: number }, { x: number; y: number }]
        const [near, far] = ends.sort((p, q) => Math.hypot(p.x - squad.center.x, p.y - squad.center.y) - Math.hypot(q.x - squad.center.x, q.y - squad.center.y))
        const span = Math.hypot(far.x - near.x, far.y - near.y), ux = (far.x - near.x) / span, uy = (far.y - near.y) / span
        const start = { x: near.x - ux * 80, y: near.y - uy * 80 }, goal = { x: far.x + ux * 120, y: far.y + uy * 120 }
        orderMove(battle, squad.id, start)
        for (let t = 0; t < 240 && squad.march?.moving !== false; t += 1) run(battle, 1)
        expect(Math.hypot(squad.march!.x - start.x, squad.march!.y - start.y)).toBeLessThan(60)
        orderMove(battle, squad.id, goal)
        run(battle, 5)
        let slowest = Infinity, waded = false
        for (let i = 0; i < 40 && squad.march!.moving && Math.hypot(squad.march!.x - goal.x, squad.march!.y - goal.y) > 40; i++) {
            const { x, y } = squad.march!
            run(battle, 5)
            expect(squad.order).toBe('move')
            slowest = Math.min(slowest, Math.hypot(squad.march!.x - x, squad.march!.y - y) / 5)
            waded ||= battle.members.get(squad.id)!.some(s => getPlayableTile(battle.grid, Math.round(s.x / TILE_PX), Math.round(s.y / TILE_PX)) === TILE.WATER)
        }
        expect(waded).toBe(true)
        expect(Math.hypot(squad.march!.x - goal.x, squad.march!.y - goal.y)).toBeLessThanOrEqual(40)
        // 兵を岸に残すと、隊列は川の中を最低速で這い、0.5px/秒を切る。
        expect(slowest).toBeGreaterThan(.8)
    }, 120000)

    it('騎兵は0.5倍、騎兵以外は0.2倍の速さで川を歩いて渡れる', () => {
        const battle = makeBattle('777777')
        orderArmy(battle, 'cpu', 'hold')
        run(battle, .1)
        const river = riverSpot(battle, battle.homes.player)
        expect(getPlayableTile(battle.grid, Math.round(river.x / TILE_PX), Math.round(river.y / TILE_PX))).toBe(TILE.WATER)
        for (const type of ['infantry', 'archer', 'supply', 'engineer'] as const) expect(getTerrainSpeedMultiplier(battle.grid, river.x, river.y, type)).toBe(.2)
        expect(getTerrainSpeedMultiplier(battle.grid, river.x, river.y, 'cavalry')).toBe(.5)
        expect(isBlocked(battle.grid, river.x, river.y)).toBe(false)
        // 橋を架けられる向こう岸どうしを、橋なしで渡らせる
        const [a, b] = previewConstruction(battle, 'player', 'bridge', river).ends as [{ x: number; y: number }, { x: number; y: number }]
        const crossTime = (type: UnitType) => {
            const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === type)!
            leaveCompany(battle, squad)
            // 川幅が狭いので、隊列が向こう岸へはみ出さないよう、手前の岸から少し下がった所に小さくまとめて置く。
            const span = Math.hypot(a.x - b.x, a.y - b.y), start = { x: a.x + (a.x - b.x) / span * 20, y: a.y + (a.y - b.y) / span * 20 }
            battle.members.get(squad.id)!.forEach((s, i) => { s.x = start.x + (i % 8 - 3.5) * 3; s.y = start.y + (Math.floor(i / 8) - 4) * 3 })
            run(battle, .1)
            orderMove(battle, squad.id, b)
            let t = 0
            for (; t < 90 && Math.hypot(squad.center.x - b.x, squad.center.y - b.y) > 24; t += .5) run(battle, .5)
            return t
        }
        const cavalry = crossTime('cavalry')
        const infantry = crossTime('infantry')
        expect(cavalry).toBeLessThan(90)
        expect(infantry).toBeLessThan(90)
        expect(cavalry).toBeLessThan(infantry)
    }, 240000)
})

describe('地形の種類', () => {
    const seeds = ['123456', '777777', '424242', '851651', '512108', '999999']
    const waterTiles = (grid: number[][]) => grid.flat().filter(t => t === TILE.WATER || t === TILE.BRIDGE).length
    for (const mapType of MAP_TYPES) for (const seed of seeds) {
        it(`${mapType}: 両軍の砦を置けて、互いに行き来できる（SEED ${seed}）`, () => {
            const battle = makeBattle(seed, 'field', mapType)
            expect(mapTypeOf(battle.grid)).toBe(mapType)
            const [human, monster] = battle.forts
            const path = findPath(battle.grid, human!.assaultPoints[0]!.x, human!.assaultPoints[0]!.y, monster!.assaultPoints[0]!.x, monster!.assaultPoints[0]!.y)
            expect(routeIsClear(battle, path)).toBe(true)
        })
    }
    it('草原には水がなく、砂漠の水はオアシスだけで、魔王城付近には必ず川がある', () => {
        for (const seed of seeds) {
            const grid = (type: MapType) => generateMap(createMulberry32(hashString(seed)), type).mapGrid
            expect(waterTiles(grid('meadow'))).toBe(0)
            const desert = grid('desert')
            expect(waterTiles(desert)).toBeGreaterThan(0)
            // オアシスの水は戦場の端に届かない（川ではない）。
            const edge = [...desert[0]!, ...desert[desert.length - 1]!, ...desert.map(row => row[0]!), ...desert.map(row => row[row.length - 1]!)]
            expect(edge.filter(t => t === TILE.WATER).length).toBe(0)
            expect(waterTiles(grid('demonland'))).toBeGreaterThan(0)
        }
    })
    it('攻城戦は魔王城付近、防衛戦は標準の地形で戦う', () => {
        expect(mapTypeForMode('siege', 'desert')).toBe('demonland')
        expect(mapTypeForMode('defense', 'desert')).toBe('standard')
        expect(mapTypeForMode('field', 'desert')).toBe('desert')
    })
})

describe('開戦時の編成', () => {
    const modes: BattleMode[] = ['field', 'siege', 'defense']

    it('既定の編成なら、従来どおりの部隊になり、残りの予算が予備になる', () => {
        const battle = makeBattle('123456', 'field', 'standard', defaultDeployment('field', 'player'))
        expect(battle.formations.player.type).toBe('line')
        expect(battle.squads.filter(sq => sq.owner === 'player')).toHaveLength(Object.values(INITIAL_SQUADS).reduce((a, b) => a + b, 0))
        // 歩兵420 + 槍兵150×2 + 弓兵300×2 + 騎兵140×4 + 補給兵40×2 + 工兵60×3 + 偵察兵5×4 = 2,160 を予算7,000から払う。
        expect(deployedCost(defaultDeployment('field', 'player'))).toBe(2160)
        expect(battle.forts.find(f => f.owner === 'player')!.reserves).toBe(4840)
        expect(battle.forts.find(f => f.owner === 'cpu')!.reserves).toBe(4840)
    })

    it('部隊の兵種と人数・開戦時の陣を決められ、兵種ごとの予算が予備から差し引かれる', () => {
        const plan: DeploymentPlan = { formation: 'crane', squads: [{ type: 'cavalry', size: 50 }, { type: 'infantry', size: 100 }, { type: 'archer', size: 25 }] }
        const battle = makeBattle('123456', 'field', 'standard', plan)
        expect(battle.formations.player.type).toBe('crane')
        const squads = battle.squads.filter(sq => sq.owner === 'player')
        // 兵種の順に並べ直して布陣する。
        expect(squads.map(sq => [sq.type, sq.size, sq.count])).toEqual([['infantry', 100, 100], ['archer', 25, 25], ['cavalry', 50, 50]])
        // 騎兵50×4 + 歩兵100×1 + 弓兵25×2
        expect(battle.forts.find(f => f.owner === 'player')!.reserves).toBe(armyBudget('field', 'player') - 350)
        // 魔王軍は既定の編成のまま。
        expect(battle.formations.cpu.type).toBe('line')
        expect(battle.forts.find(f => f.owner === 'cpu')!.reserves).toBe(4840)
    })

    it('予算を超える部隊は外れ、増援は兵種ごとの予算を予備から払う', () => {
        // 騎兵70人の小隊は280。防衛戦の予算4,500では16小隊（4,480）まで。
        const plan = normalizeDeployment({ formation: 'line', squads: Array.from({ length: 20 }, () => ({ type: 'cavalry' as const, size: 70 })) }, 'defense', 'player')
        expect(plan.squads).toHaveLength(16)
        expect(deployedCost(plan)).toBe(4480)
        const battle = makeBattle('123456')
        const fort = battle.forts.find(f => f.owner === 'player')!
        const before = fort.reserves, squads = new Set(battle.squads)
        for (let t = 0; t < 10; t += .5) updateBattle(battle, .5)
        const added = battle.squads.filter(sq => sq.owner === 'player' && !squads.has(sq))
        expect(added.length).toBeGreaterThan(0)
        expect(before - fort.reserves).toBe(added.reduce((sum, sq) => sum + sq.size * UNIT_COST[sq.type], 0))
    })

    it('人数は範囲に収まり、布陣できる上限を超える部隊は外れる', () => {
        for (const mode of modes) {
            const plan = normalizeDeployment({ formation: 'line', squads: Array.from({ length: 60 }, () => ({ type: 'infantry' as const, size: 999 })) }, mode, 'player')
            expect(plan.squads.every(sq => sq.size === SQUAD_SIZE.infantry * 2)).toBe(true)
            expect(plan.squads.reduce((sum, sq) => sum + sq.size, 0)).toBeLessThanOrEqual(deployLimit(mode, 'player'))
            expect(normalizeDeployment({ formation: 'line', squads: [{ type: 'archer', size: 1 }] }, mode, 'player').squads[0]!.size).toBe(10)
            // 偵察兵は1小隊1〜5人。
            expect(normalizeDeployment({ formation: 'line', squads: [{ type: 'scout', size: 1 }, { type: 'scout', size: 30 }] }, mode, 'player').squads.map(sq => sq.size)).toEqual([1, 5])
        }
    })

    it('プリセットはどの戦場でも布陣できる上限に収まり、全兵種を含む', () => {
        for (const mode of modes) for (const preset of DEPLOYMENT_PRESETS) {
            const plan = presetDeployment(preset.key, mode, 'player')
            expect(plan.formation).toBe(preset.formation)
            expect(plan.squads.reduce((sum, sq) => sum + sq.size, 0)).toBeLessThanOrEqual(deployLimit(mode, 'player'))
            expect(new Set(plan.squads.map(sq => sq.type)).size).toBe(UNIT_TYPES.length)
        }
        for (const mode of ['field', 'defense'] as const) expect(presetDeployment('default', mode, 'player')).toEqual(defaultDeployment(mode, 'player'))
    })

    it('プリセットはどれも同じ予算で組まれ、規模で布陣の予算が変わる', () => {
        for (const mode of ['field', 'defense'] as const) {
            const standard = deployedCost(defaultDeployment(mode, 'player'))
            for (const preset of DEPLOYMENT_PRESETS) for (const scale of DEPLOYMENT_SCALES) {
                const plan = presetDeployment(preset.key, mode, 'player', scale.key)
                const target = standard * scale.factor, label = `${mode}/${preset.key}/${scale.key}`
                expect(deployedCost(plan), label).toBeLessThanOrEqual(Math.round(target))
                // 布陣できる人数の上限にかからなければ、狙った予算をほぼ使い切る。
                if (deployedCount(plan) < deployLimit(mode, 'player') - 60) expect(deployedCost(plan), label).toBeGreaterThan(target * .93)
                expect(new Set(plan.squads.map(sq => sq.type)).size, label).toBe(UNIT_TYPES.length)
                // 規模を変えても、小隊と中隊の組み方は変わらない。
                expect(plan.squads.map(sq => [sq.type, sq.company]), label).toEqual(presetDeployment(preset.key, mode, 'player').squads.map(sq => [sq.type, sq.company]))
            }
            // 安い歩兵の多い大軍は人数が多く、高い騎兵の多い編成は少ない。
            expect(deployedCount(presetDeployment('horde', mode, 'player'))).toBeGreaterThan(deployedCount(presetDeployment('default', mode, 'player')) * 1.2)
            expect(deployedCount(presetDeployment('cavalry', mode, 'player'))).toBeLessThan(deployedCount(presetDeployment('default', mode, 'player')))
        }
        // 増援のない攻め手は、どのプリセットも予算のほとんどを布陣に使う（人数の上限にかかる大軍を除く）。
        for (const preset of DEPLOYMENT_PRESETS) {
            const plan = presetDeployment(preset.key, 'siege', 'player')
            expect(deployedCost(plan), preset.key).toBeLessThanOrEqual(armyBudget('siege', 'player'))
            if (deployedCount(plan) < deployLimit('siege', 'player') - 60) expect(deployedCost(plan), preset.key).toBeGreaterThan(armyBudget('siege', 'player') * .93)
        }
    })

    it('開戦前に編成し直すと、人間軍だけが布陣し直し、予備兵も変わる', () => {
        const battle = makeBattle('123456')
        const cpuSoldiers = battle.soldiers.filter(s => s.owner === 'cpu')
        redeployArmy(battle, 'player', { formation: 'scale', squads: [{ type: 'pikeman', size: 80 }, { type: 'pikeman', size: 40 }] })
        const squads = battle.squads.filter(sq => sq.owner === 'player')
        expect(squads.map(sq => [sq.number, sq.size, sq.count])).toEqual([[1, 80, 80], [2, 40, 40]])
        expect(battle.soldiers.filter(s => s.owner === 'player')).toHaveLength(120)
        expect(battle.soldiers.filter(s => s.owner === 'cpu')).toEqual(cpuSoldiers)
        expect(battle.formations.player.type).toBe('scale')
        expect(battle.forts.find(f => f.owner === 'player')!.reserves).toBe(armyBudget('field', 'player') - 240)
        updateBattle(battle, .1)
        expect(battle.squads.filter(sq => sq.owner === 'player').every(sq => sq.count === sq.size)).toBe(true)
    })

    it('攻城戦の人間軍は2,500人まで布陣できる', () => {
        expect(armyBudget('siege', 'player')).toBe(4500)
        expect(deployLimit('siege', 'player')).toBe(2500)
        const plan: DeploymentPlan = { formation: 'line', squads: [...Array.from({ length: 20 }, () => ({ type: 'infantry' as const, size: 100 })), ...Array.from({ length: 5 }, () => ({ type: 'pikeman' as const, size: 100 }))] }
        expect(normalizeDeployment(plan, 'siege', 'player').squads).toHaveLength(25)
        expect(normalizeDeployment({ ...plan, squads: [...plan.squads, { type: 'archer', size: 10 }] }, 'siege', 'player').squads).toHaveLength(25)
        const battle = makeBattle('123456', 'siege', undefined, plan)
        expect(summarize(battle).player.total).toBe(2500)
    })

    it('攻城戦の攻め手は編成どおりに布陣する（増援なし）', () => {
        const plan = presetDeployment('cavalry', 'siege', 'player')
        const battle = makeBattle('123456', 'siege', undefined, plan)
        expect(battle.formations.player.type).toBe('arrow')
        expect(summarize(battle).player.total).toBe(plan.squads.reduce((sum, sq) => sum + sq.size, 0))
    })
})

describe('開戦前の中隊の配置', () => {
    const playerCompanies = (battle: ReturnType<typeof makeBattle>) => battle.companies.filter(c => c.owner === 'player')
    const middle = (battle: ReturnType<typeof makeBattle>, id: number) => {
        const corners = companySquads(battle, id).flatMap(sq => { const { width, depth } = squadBlock(sq.type, sq.size); return [toWorld(sq.anchor, sq.facing, 0, -width / 2), toWorld(sq.anchor, sq.facing, -depth, width / 2)] })
        return { x: (Math.min(...corners.map(p => p.x)) + Math.max(...corners.map(p => p.x))) / 2, y: (Math.min(...corners.map(p => p.y)) + Math.max(...corners.map(p => p.y))) / 2 }
    }
    /** 中隊を置ける地点を、今の場所から遠い順に探す。 */
    const openPoint = (battle: ReturnType<typeof makeBattle>, id: number) => {
        const area = placementArea(battle, 'player'), from = middle(battle, id)
        const xs = area.map(p => p.x), ys = area.map(p => p.y), points = []
        for (let x = Math.min(...xs); x <= Math.max(...xs); x += 16) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 16) points.push({ x, y })
        return points.sort((a, b) => Math.hypot(b.x - from.x, b.y - from.y) - Math.hypot(a.x - from.x, a.y - from.y)).find(p => previewPlacement(battle, { companyId: id }, p).valid)!
    }

    it('空いた場所へ中隊を移すと、兵も持ち場も移り、開戦しても動かない', () => {
        const battle = makeBattle('123456')
        const company = playerCompanies(battle)[0]!
        const point = openPoint(battle, company.id)
        const before = middle(battle, company.id)
        const soldier = battle.members.get(company.squadIds[0]!)![0]!, x = soldier.x, y = soldier.y
        expect(placeUnit(battle, { companyId: company.id }, point)).toBe(true)
        const after = middle(battle, company.id)
        expect(after.x).toBeCloseTo(point.x); expect(after.y).toBeCloseTo(point.y)
        expect(soldier.x - x).toBeCloseTo(point.x - before.x); expect(soldier.y - y).toBeCloseTo(point.y - before.y)
        updateBattle(battle, 1 / 30)
        const started = middle(battle, company.id)
        expect(started.x).toBeCloseTo(point.x); expect(started.y).toBeCloseTo(point.y)
    })

    it('他の中隊と重なる場所には置けない', () => {
        const battle = makeBattle('123456')
        const [company, other] = playerCompanies(battle)
        const point = middle(battle, other!.id), before = middle(battle, company!.id)
        expect(previewPlacement(battle, { companyId: company!.id }, point)).toMatchObject({ valid: false, reason: '他の部隊と重なっています' })
        expect(placeUnit(battle, { companyId: company!.id }, point)).toBe(false)
        expect(middle(battle, company!.id)).toEqual(before)
        expect(company!.placed).toBeNull()
    })

    it('全体の初期位置から離れすぎる場所には置けない', () => {
        const battle = makeBattle('123456')
        const company = playerCompanies(battle)[0]!
        const { anchor } = battle.formations.player
        expect(previewPlacement(battle, { companyId: company.id }, { x: anchor.x + 600, y: anchor.y })).toMatchObject({ valid: false, reason: '陣から離れすぎています' })
    })

    it('自軍の砦の中には、建物があっても置け、柵にかかる場所には置けない', () => {
        const battle = makeBattle('123456')
        const fort = battle.forts.find(f => f.owner === 'player')!
        for (const target of [{ companyId: playerCompanies(battle)[0]!.id }, { squadId: battle.squads.find(sq => sq.owner === 'player' && sq.type === 'engineer')!.id }]) {
            // 砦の前の柵（正門の脇）にかかる場所には置けない。
            const wall = localToGrid(fort, FORT_DEPTH - 1, 3)
            expect(previewPlacement(battle, target, { x: wall.gx * TILE_PX, y: wall.gy * TILE_PX })).toMatchObject({ valid: false, reason: '柵や川にかかっています' })
        }
        const company = playerCompanies(battle)[0]!
        expect(previewPlacement(battle, { companyId: company.id }, fort).valid).toBe(true)
        expect(placeUnit(battle, { companyId: company.id }, { x: fort.x, y: fort.y })).toBe(true)
        // 兵は建物の上に立たず、開戦しても砦の中に留まる。
        for (const squad of companySquads(battle, company.id)) for (const s of battle.members.get(squad.id)!) expect(battle.paths.passable(s.x, s.y)).toBe(true)
        updateBattle(battle, 1 / 30)
        const after = middle(battle, company.id)
        expect(after.x).toBeCloseTo(fort.x); expect(after.y).toBeCloseTo(fort.y)
        // 建物のマスは置けない色に塗らない。
        const command = localToGrid(fort, 2, 7)
        const engineer = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'engineer')!
        expect(placementMap(battle, { squadId: engineer.id }).find(c => c.gx === command.gx && c.gy === command.gy && c.kind === 'blocked')).toBeUndefined()
    })

    it('置いた中隊の周りには他の中隊を置けず、残りの中隊は置いた場所に重ならない', () => {
        const battle = makeBattle('123456')
        const [company, other] = playerCompanies(battle)
        expect(placeUnit(battle, { companyId: company!.id }, openPoint(battle, company!.id))).toBe(true)
        expect(placeUnit(battle, { companyId: other!.id }, middle(battle, company!.id))).toBe(false)
        const box = (id: number) => {
            const points = companySquads(battle, id).flatMap(sq => { const { width, depth } = squadBlock(sq.type, sq.size); return [toWorld(sq.anchor, sq.facing, 0, -width / 2), toWorld(sq.anchor, sq.facing, -depth, width / 2)] })
            return { minX: Math.min(...points.map(p => p.x)), maxX: Math.max(...points.map(p => p.x)), minY: Math.min(...points.map(p => p.y)), maxY: Math.max(...points.map(p => p.y)) }
        }
        const a = box(company!.id)
        for (const rest of playerCompanies(battle).slice(1)) {
            const b = box(rest.id)
            expect(a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY, `第${rest.number}中隊`).toBe(false)
        }
    })

    it('人数を変えて編成し直しても配置は残り、陣形を変えると元の陣に戻る', () => {
        const battle = makeBattle('123456')
        const plan = defaultDeployment('field', 'player')
        const first = playerCompanies(battle)[0]!
        const point = openPoint(battle, first.id)
        expect(placeUnit(battle, { companyId: first.id }, point)).toBe(true)
        redeployArmy(battle, 'player', { ...plan, squads: plan.squads.map(sq => sq.type === 'supply' ? { ...sq, size: sq.size - 5 } : sq) })
        const kept = playerCompanies(battle)[0]!
        expect(kept.placed).toEqual(point)
        expect(middle(battle, kept.id).x).toBeCloseTo(point.x)
        redeployArmy(battle, 'player', { ...plan, formation: 'crane' })
        expect(playerCompanies(battle).every(c => c.placed === null)).toBe(true)
    })

    it('中隊に入らない小隊も中隊と同じように置け、編成し直しても残る', () => {
        const battle = makeBattle('123456')
        for (const type of ['engineer', 'supply'] as UnitType[]) {
            const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === type)!
            const area = placementArea(battle, 'player'), xs = area.map(p => p.x), ys = area.map(p => p.y), points = []
            for (let x = Math.min(...xs); x <= Math.max(...xs); x += 16) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 16) points.push({ x, y })
            const point = points.find(p => previewPlacement(battle, { squadId: squad.id }, p).valid)!
            const soldier = battle.members.get(squad.id)![0]!, x = soldier.x, anchor = { ...squad.anchor }
            expect(placeUnit(battle, { squadId: squad.id }, point)).toBe(true)
            expect(squad.placed).toEqual(point)
            expect(squad.anchor).not.toEqual(anchor)
            expect(soldier.x - x).toBeCloseTo(squad.anchor.x - anchor.x)
            // 他の小隊・中隊の所には置けない。
            const other = battle.companies.find(c => c.owner === 'player')!
            expect(previewPlacement(battle, { squadId: squad.id }, middle(battle, other.id)).valid).toBe(false)
        }
        const engineer = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'engineer')!
        const placed = { ...engineer.placed! }, posted = { ...engineer.anchor }
        updateBattle(battle, 1 / 30)
        expect(engineer.anchor.x).toBeCloseTo(posted.x); expect(engineer.anchor.y).toBeCloseTo(posted.y)
        redeployArmy(battle, 'player', defaultDeployment('field', 'player'))
        const again = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'engineer')!
        expect(again.placed).toEqual(placed)
    })

    it('中隊に入っている小隊は、小隊だけでは置けない', () => {
        const battle = makeBattle('123456')
        const squad = battle.squads.find(sq => sq.owner === 'player' && sq.type === 'infantry')!
        expect(previewPlacement(battle, { squadId: squad.id }, squad.anchor).valid).toBe(false)
        expect(placeUnit(battle, { squadId: squad.id }, squad.anchor)).toBe(false)
    })

    it('ドラッグ中に塗るマスは、砦と川などの置けない地形と、掴んだもの以外の部隊', () => {
        const battle = makeBattle('123456')
        const [company, other] = playerCompanies(battle)
        const cells = placementMap(battle, { companyId: company!.id })
        const kindAt = (p: { x: number; y: number }) => cells.find(c => c.gx === Math.round(p.x / TILE_PX) && c.gy === Math.round(p.y / TILE_PX))?.kind
        expect(kindAt(middle(battle, other!.id))).toBe('unit')
        expect(kindAt(middle(battle, company!.id))).toBeUndefined()
        const fort = fortFootprint(battle.forts.find(f => f.owner === 'player')!)
        expect(cells.some(c => c.kind === 'blocked' && c.gx * TILE_PX >= fort.minX && c.gx * TILE_PX <= fort.maxX && c.gy * TILE_PX >= fort.minY && c.gy * TILE_PX <= fort.maxY)).toBe(true)
        // 置ける場所は赤いマスにかからない（色と判定が食い違わない）。部隊の黄色いマスは、丸めの分だけ隣り合う部隊と接することがある。
        const painted = new Set(cells.filter(c => c.kind === 'blocked').map(c => `${c.gx},${c.gy}`))
        const area = placementArea(battle, 'player'), xs = area.map(p => p.x), ys = area.map(p => p.y)
        let checked = 0
        for (let x = Math.min(...xs); x <= Math.max(...xs); x += 32) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 32) {
            const plan = previewPlacement(battle, { companyId: company!.id }, { x, y })
            if (plan.valid) { checked++; expect(plan.area.some(c => painted.has(`${c.gx},${c.gy}`)), `${x},${y}`).toBe(false) }
        }
        expect(checked).toBeGreaterThan(0)
    })

    it('開戦後に陣全体を動かすと、配置した中隊も陣の持ち場に戻る', () => {
        const battle = makeBattle('123456')
        const company = playerCompanies(battle)[0]!
        const point = openPoint(battle, company.id)
        expect(placeUnit(battle, { companyId: company.id }, point)).toBe(true)
        const { anchor } = battle.formations.player
        moveFormation(battle, 'player', { x: anchor.x + 40, y: anchor.y })
        updateBattle(battle, 1 / 30)
        expect(Math.hypot(middle(battle, company.id).x - point.x, middle(battle, company.id).y - point.y)).toBeGreaterThan(10)
    })
})

describe('中隊', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    /** 中隊のかたまりの長方形（小隊の間も含む）にかかる柵・川の点と、砦の敷地に入る点の数。 */
    const companyObstacles = (battle: ReturnType<typeof makeBattle>, companyId: number) => {
        const squads = companySquads(battle, companyId)
        const { fx, fy, rx, ry } = axes(squads[0]!.facing)
        const corners = squads.flatMap(sq => {
            const { width, depth } = squadBlock(sq.type, sq.size)
            return [[0, -.5], [0, .5], [-1, -.5], [-1, .5]].map(([f, l]) => toWorld(sq.anchor, sq.facing, f! * depth, l! * width))
        })
        const forwards = corners.map(p => p.x * fx + p.y * fy), laterals = corners.map(p => p.x * rx + p.y * ry)
        let blockedPoints = 0, fortPoints = 0
        for (let f = Math.min(...forwards); f <= Math.max(...forwards); f += 4) for (let l = Math.min(...laterals); l <= Math.max(...laterals); l += 4) {
            const x = fx * f + rx * l, y = fy * f + ry * l
            if (!battle.paths.passable(x, y)) blockedPoints++
            if (battle.forts.some(fort => { const area = fortFootprint(fort); return x > area.minX && x < area.maxX && y > area.minY && y < area.maxY })) fortPoints++
        }
        return { blockedPoints, fortPoints }
    }

    it('開戦時、どの戦いのどの陣形でも、中隊は砦の壁や川で分断されず、敵に接しない', () => {
        for (const mode of ['field', 'siege', 'defense'] as BattleMode[]) for (const key of ['pike', 'combined']) for (const { type } of FORMATIONS) {
            const battle = makeBattle('123456', mode, undefined, { ...presetDeployment(key, mode, 'player'), formation: type })
            for (const company of battle.companies) expect(companyObstacles(battle, company.id), `${mode}/${key}/${type}/${company.owner}${company.number}`).toEqual({ blockedPoints: 0, fortPoints: 0 })
            const reach = (owner: string) => battle.soldiers.filter(s => s.owner === owner).map(s => s.x)
            expect(Math.min(...reach('cpu')) - Math.max(...reach('player')), `${mode}/${key}/${type}`).toBeGreaterThan(100)
        }
    }, 120000)

    it('魔王軍もランダムな陣形で初めから布陣し、中隊は砦の壁で分断されない', () => {
        for (const { type } of FORMATIONS) {
            const { mapGrid } = generateMap(createMulberry32(hashString('123456')), mapTypeForMode('field', 'standard'))
            const battle = createBattle(mapGrid, createMulberry32(1), 'field', { cpu: cpuDeployment('field', () => FORMATIONS.findIndex(f => f.type === type) / FORMATIONS.length) })
            expect(battle.formations.cpu.type).toBe(type)
            for (const company of battle.companies) expect(companyObstacles(battle, company.id).fortPoints, `${type}/${company.owner}${company.number}`).toBe(0)
        }
    }, 60000)

    it('開戦後に持ち場を組み直しても、中隊は壁や川にかからない', () => {
        const battle = makeBattle('123456', 'field', undefined, { ...presetDeployment('pike', 'field', 'player'), formation: 'circle' })
        updateBattle(battle, 1 / 30)
        for (const company of battle.companies) expect(companyObstacles(battle, company.id)).toEqual({ blockedPoints: 0, fortPoints: 0 })
    })

    it('編成を奥行きのある陣に変えて戻すと、陣の位置も正門前に戻る', () => {
        const battle = makeBattle('123456')
        const anchor = { ...battle.formations.player.anchor }
        redeployArmy(battle, 'player', { ...presetDeployment('pike', 'field', 'player'), formation: 'circle' })
        expect(battle.formations.player.anchor.x).toBeGreaterThan(anchor.x)
        for (const company of battle.companies) expect(companyObstacles(battle, company.id).fortPoints).toBe(0)
        redeployArmy(battle, 'player', defaultDeployment('field', 'player'))
        expect(battle.formations.player.anchor).toEqual(anchor)
    })

    it('開戦時、歩兵・槍兵・弓兵・騎兵の小隊はみな同じ兵種の隣り合う小隊と中隊を組み、工兵と補給兵は中隊に入らない', () => {
        const battle = makeBattle('123456')
        for (const owner of ['player', 'cpu'] as const) {
            const squads = battle.squads.filter(sq => sq.owner === owner)
            for (const squad of squads) {
                if (joinsCompany(squad.type)) expect(battle.companyById.get(squad.companyId)?.squadIds).toContain(squad.id)
                else expect(battle.companyById.has(squad.companyId)).toBe(false)
            }
            for (const company of battle.companies.filter(c => c.owner === owner)) {
                const members = companySquads(battle, company.id)
                expect(members.length).toBeGreaterThan(0)
                expect(members.length).toBeLessThanOrEqual(COMPANY_MAX_SQUADS)
                expect(new Set(members.map(sq => sq.type)).size).toBe(1)
            }
            // 歩兵6小隊は3小隊ずつの2中隊、騎兵4小隊は1中隊。
            const companiesOf = (type: UnitType) => battle.companies.filter(c => c.owner === owner && companySquads(battle, c.id)[0]!.type === type)
            expect(companiesOf('infantry').map(c => c.squadIds.length)).toEqual([3, 3])
            expect(companiesOf('cavalry').map(c => c.squadIds.length)).toEqual([4])
        }
        expect(battle.companies.filter(c => c.owner === 'player').map(c => c.number)).toEqual(battle.companies.filter(c => c.owner === 'player').map((_, i) => i + 1))
    })

    it('中隊を動かすと、小隊は横に並んで同じ向きで構える', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id)[0]!.type === 'infantry')!
        const squads = companySquads(battle, company.id)
        // ほかの部隊の間を抜ける押し合いは見ないので、中隊の兵だけを残す。
        for (const s of battle.soldiers) if (s.owner === 'player' && !company.squadIds.includes(s.squadId)) { s.state = 'dead'; s.deathTime = battle.time }
        run(battle, .1)
        // 中隊からまっすぐ川を渡らずに行ける開けた地点へ動かす。
        const from = { x: squads.reduce((sum, sq) => sum + sq.center.x, 0) / squads.length, y: squads.reduce((sum, sq) => sum + sq.center.y, 0) / squads.length }
        const clear = (p: { x: number; y: number }, reach: number) => [-1, -.5, 0, .5, 1].every(dy => [-1, -.5, 0, .5, 1].every(dx => battle.paths.passable(p.x + dx * reach, p.y + dy * reach)))
        const dry = (p: { x: number; y: number }) => clear(p, 100)
            && Array.from({ length: 21 }, (_, i) => i / 20).every(t => clear({ x: from.x + (p.x - from.x) * t, y: from.y + (p.y - from.y) * t }, 30))
        const point = Array.from({ length: 48 }, (_, i) => {
            const angle = (i % 16) / 16 * Math.PI * 2, distance = 100 + Math.floor(i / 16) * 40
            return { x: from.x + Math.cos(angle) * distance, y: from.y + Math.sin(angle) * distance }
        }).find(dry)!
        orderCompanyMove(battle, company.id, point)
        expect(squads.every(sq => sq.order === 'move')).toBe(true)
        expect(new Set(squads.map(sq => sq.facing.toFixed(6))).size).toBe(1)
        // 小隊の持ち場は互いに重ならず、まん中が指定地点に来る。
        const facing = squads[0]!.facing
        const { rx, ry } = axes(facing)
        const laterals = squads.map(sq => (sq.anchor.x - point.x) * rx + (sq.anchor.y - point.y) * ry).sort((a, b) => a - b)
        for (let i = 1; i < laterals.length; i++) expect(laterals[i]! - laterals[i - 1]!).toBeGreaterThanOrEqual(squadBlock('infantry', 70).width)
        expect(Math.abs(laterals[0]! + laterals.at(-1)!)).toBeLessThan(1)
        run(battle, 45)
        for (const squad of squads) {
            const post = toWorld(squad.anchor, squad.facing, -squadBlock(squad.type, squad.count).depth / 2, 0)
            expect(Math.hypot(squad.center.x - post.x, squad.center.y - post.y)).toBeLessThan(25)
        }
    }, 60000)

    it('中隊での攻撃は、敵の中隊のうち各小隊に最も近い見えている小隊を狙う', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        const own = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id)[0]!.type === 'infantry')!
        const enemy = battle.companies.find(c => c.owner === 'cpu' && companySquads(battle, c.id)[0]!.type === 'infantry')!
        const byDistance = (squads: Squad[], from: Squad) => [...squads].sort((a, b) => Math.hypot(a.center.x - from.center.x, a.center.y - from.center.y) - Math.hypot(b.center.x - from.center.x, b.center.y - from.center.y))
        // 先頭の小隊に最も近い敵だけを視界の外にする。
        const head = companySquads(battle, own.id)[0]!
        const hidden = byDistance(companySquads(battle, enemy.id), head)[0]!
        for (const squad of companySquads(battle, enemy.id)) squad.seenCount = squad === hidden ? 0 : 1
        orderCompanyAttack(battle, own.id, { companyId: enemy.id })
        expect(head.targetSquadId).not.toBe(hidden.id)
        for (const squad of companySquads(battle, own.id)) {
            expect(squad.order).toBe('attack')
            const nearest = byDistance(companySquads(battle, enemy.id).filter(isSquadSeen), squad)[0]!
            expect(squad.targetSquadId).toBe(nearest.id)
        }
    })

    it('増援の小隊は陣にいる同じ兵種の中隊に加わり、全滅した小隊は中隊から外れる', () => {
        const battle = makeBattle('123456')
        const deployed = Math.max(...battle.squads.map(sq => sq.id))
        for (let t = 0; t < 120 && !battle.squads.some(sq => sq.owner === 'player' && sq.id > deployed && joinsCompany(sq.type)); t += 1) run(battle, 1)
        const added = battle.squads.find(sq => sq.owner === 'player' && sq.id > deployed && joinsCompany(sq.type))!
        const company = battle.companyById.get(added.companyId)!
        expect(company.squadIds).toContain(added.id)
        expect(company.squadIds.length).toBeLessThanOrEqual(COMPANY_MAX_SQUADS)
        expect(companySquads(battle, company.id).every(sq => sq.type === added.type)).toBe(true)
        for (const s of battle.members.get(added.id)!) { s.hp = 0; s.state = 'dead'; s.deathTime = battle.time }
        run(battle, 1 / 30)
        expect(battle.companyById.get(added.companyId)?.squadIds ?? []).not.toContain(added.id)
        expect(battle.companies.every(c => c.squadIds.length > 0)).toBe(true)
    }, 60000)

    it('開戦前に編成し直すと、中隊も組み直す', () => {
        const battle = makeBattle('123456')
        redeployArmy(battle, 'player', { formation: 'line', squads: Array.from({ length: 8 }, () => ({ type: 'archer' as const, size: 60 })) })
        const companies = battle.companies.filter(c => c.owner === 'player')
        expect(companies.map(c => c.squadIds.length)).toEqual([4, 4])
        expect(companies.map(c => c.number)).toEqual([1, 2])
    })
})

describe('編成で組む中隊', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }
    /** 槍・歩・弓の混成中隊と、槍・騎の中隊を組み、残りは自動の中隊にする編成。 */
    const mixedPlan = (): DeploymentPlan => ({
        formation: 'line',
        squads: [
            { type: 'archer', size: 60, company: 5 }, { type: 'pikeman', size: 50, company: 5 }, { type: 'infantry', size: 70, company: 5 },
            { type: 'pikeman', size: 50, company: 9 }, { type: 'cavalry', size: 35, company: 9 },
            { type: 'infantry', size: 70 }, { type: 'infantry', size: 70 }, { type: 'archer', size: 60 },
        ],
    })

    it('編成の中隊は1中隊4小隊までにし、番号を元の順に1から詰める', () => {
        const plan = normalizeDeployment({ formation: 'line', squads: [...mixedPlan().squads, ...Array.from({ length: 4 }, () => ({ type: 'infantry' as const, size: 70, company: 5 }))] }, 'field', 'player')
        const companies = plannedCompanies(plan)
        expect(companies[0]!.indices).toHaveLength(4)
        expect(companies[1]!.indices.map(i => plan.squads[i]!.type).sort()).toEqual(['cavalry', 'pikeman'])
        // あふれた歩兵（3小隊）と中隊に入れていなかった歩兵（2小隊）・弓兵は、兵種ごとの中隊にまとめて後ろに加える。小隊だけで残る小隊はない。
        expect(companies.map(c => c.company)).toEqual([1, 2, 3, 4, 5])
        expect(companies.slice(2).map(c => c.indices.map(i => plan.squads[i]!.type))).toEqual([['infantry', 'infantry', 'infantry'], ['infantry', 'infantry'], ['archer']])
        expect(plan.squads.every(sq => sq.company !== undefined)).toBe(true)
    })

    it('組んだ中隊は兵種を混ぜたまま布陣し、陣でひとかたまりに並ぶ（槍兵が前、弓兵が後ろ）', () => {
        const battle = makeBattle('123456', 'field', undefined, mixedPlan())
        run(battle, .1)
        const planned = battle.companies.filter(c => c.owner === 'player' && c.planned)
        // 組んだ2中隊のあとに、中隊に入れていなかった歩兵・弓兵の中隊が続く。
        expect(planned.map(c => c.number)).toEqual([1, 2, 3, 4])
        const mixed = companySquads(battle, planned[0]!.id)
        expect(mixed.map(sq => sq.type).sort()).toEqual(['archer', 'infantry', 'pikeman'])
        const facing = battle.formations.player.facing
        const { fx, fy } = axes(facing)
        const forward = (sq: (typeof mixed)[number]) => sq.center.x * fx + sq.center.y * fy
        const pike = mixed.find(sq => sq.type === 'pikeman')!, infantry = mixed.find(sq => sq.type === 'infantry')!, archer = mixed.find(sq => sq.type === 'archer')!
        expect(forward(pike)).toBeGreaterThan(forward(infantry))
        expect(forward(infantry)).toBeGreaterThan(forward(archer))
        // 中隊の小隊は互いに近く（ほかの中隊の小隊をはさまない）。
        for (const a of mixed) for (const b of mixed) expect(Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y)).toBeLessThan(110)
        // 中隊に入れていなかった小隊は、同じ兵種だけの中隊になる。
        for (const company of planned.slice(2)) expect(new Set(companySquads(battle, company.id).map(sq => sq.type)).size).toBe(1)
    })

    it('工兵・補給兵・偵察兵は、編成で中隊に入れても、増援でも中隊に入らず、ほかの兵種は小隊だけで残らない', () => {
        const plan: DeploymentPlan = { formation: 'line', squads: [{ type: 'infantry', size: 70, company: 1 }, { type: 'supply', size: 20, company: 1 }, { type: 'engineer', size: 30, company: 2 }, { type: 'engineer', size: 30 }, { type: 'scout', size: 5, company: 1 }] }
        const normalized = normalizeDeployment(plan, 'field', 'player')
        expect(normalized.squads.filter(sq => !joinsCompany(sq.type)).every(sq => sq.company === undefined)).toBe(true)
        expect(plannedCompanies(normalized)).toHaveLength(1)
        const battle = makeBattle('123456')
        for (let t = 0; t < 60; t += 1 / 30) updateBattle(battle, 1 / 30)
        // 歩兵・槍兵・弓兵・騎兵は、増援も含めて小隊だけで残らない。
        for (const sq of battle.squads) expect(battle.companyById.has(sq.companyId)).toBe(joinsCompany(sq.type))
        for (const company of battle.companies) expect(companySquads(battle, company.id).some(sq => !joinsCompany(sq.type))).toBe(false)
    }, 120000)

    it('混成中隊のプリセットで、中隊を組んだ編成になる', () => {
        for (const mode of ['field', 'siege'] as const) {
            const plan = presetDeployment('combined', mode, 'player')
            expect(plannedCompanies(plan).length).toBeGreaterThanOrEqual(7)
            const battle = makeBattle('123456', mode, undefined, plan)
            expect(battle.companies.filter(c => c.owner === 'player' && c.planned).length).toBe(plannedCompanies(plan).length)
            // 工兵・補給兵・偵察兵は中隊に入らず、ほかの小隊はみな中隊に入る。
            for (const sq of battle.squads.filter(sq => sq.owner === 'player')) expect(battle.companyById.has(sq.companyId)).toBe(joinsCompany(sq.type))
        }
    })

    it('遅い小隊に歩みをそろえた騎兵は、追いついては止まるのを繰り返さず、歩いた分だけ足を運ぶ', () => {
        const battle = makeBattle('123456', 'field', undefined, mixedPlan())
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && c.planned && companySquads(battle, c.id).some(sq => sq.type === 'cavalry'))!
        const cavalry = companySquads(battle, company.id).find(sq => sq.type === 'cavalry')!
        orderCompanyMove(battle, company.id, { x: battle.formations.player.anchor.x, y: battle.formations.player.anchor.y + 300 })
        for (let i = 0; i < 120; i++) updateBattle(battle, 1 / 60)
        const members = battle.soldiers.filter(s => s.squadId === cavalry.id)
        const leader = battle.byId.get(cavalry.leaderId)!
        const startGait = leader.gait, startX = leader.x, startY = leader.y
        let flips = 0, walking = 0
        const was = new Map(members.map(s => [s.id, s.moving]))
        for (let i = 0; i < 180; i++) {
            updateBattle(battle, 1 / 60)
            for (const s of members) {
                if (was.get(s.id) !== s.moving) flips++
                if (s.moving) walking++
                was.set(s.id, s.moving)
            }
        }
        expect(battle.stride.get(cavalry.id)).toBeLessThan(.5)
        expect(flips / members.length).toBeLessThan(3)
        expect(walking / (members.length * 180)).toBeGreaterThan(.9)
        const walked = Math.hypot(leader.x - startX, leader.y - startY)
        expect(walked).toBeGreaterThan(5)
        expect(leader.gait - startGait).toBeCloseTo(walked, -1)
    })

    it('中隊で動くと、速い小隊は一番遅い小隊に歩みをそろえる', () => {
        const battle = makeBattle('123456', 'field', undefined, mixedPlan())
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && c.planned && companySquads(battle, c.id).some(sq => sq.type === 'cavalry'))!
        const [pike, cavalry] = ['pikeman', 'cavalry'].map(t => companySquads(battle, company.id).find(sq => sq.type === t)!)
        const at = { x: battle.formations.player.anchor.x, y: battle.formations.player.anchor.y + 200 }
        orderCompanyMove(battle, company.id, at)
        run(battle, 1 / 30)
        expect(battle.stride.get(cavalry!.id)).toBeLessThan(.5)
        expect(battle.stride.get(pike!.id) ?? 1).toBeCloseTo(1)
        // 小隊に個別の指示を出した中隊はそろえない。
        company.together = false
        run(battle, 1 / 30)
        expect(battle.stride.has(cavalry!.id)).toBe(false)
    })

    it('弓兵に敵の小隊が迫ると、同じ中隊で構えている近接の小隊が迎え撃つ', () => {
        const battle = makeBattle('123456', 'field', undefined, mixedPlan())
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && c.planned && companySquads(battle, c.id).some(sq => sq.type === 'archer'))!
        orderCompany(battle, company.id, 'hold')
        const archer = companySquads(battle, company.id).find(sq => sq.type === 'archer')!
        const enemy = battle.squads.find(sq => sq.owner === 'cpu' && sq.type === 'infantry')!
        for (const s of battle.members.get(enemy.id)!) { s.x = archer.center.x + (battle.random() - .5) * 20; s.y = archer.center.y + 40 + (battle.random() - .5) * 20 }
        run(battle, 1 / 30)
        const guards = companySquads(battle, company.id).filter(sq => sq.type !== 'archer')
        expect(guards.some(sq => sq.order === 'attack' && sq.targetSquadId === enemy.id)).toBe(true)
        expect(archer.order).toBe('hold')
    })
})

describe('中隊のまとまり', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }
    /** 中隊の小隊どうし（増援で着く前の小隊は除く）の隊長の距離が、離れてよい距離を一番大きく超えた分（超えていなければ0以下）。 */
    const overreach = (battle: ReturnType<typeof makeBattle>, companyId: number) => {
        const company = battle.companyById.get(companyId)
        if (!company) return -Infinity
        const squads = companySquads(battle, companyId).filter(sq => !sq.arriving)
        let worst = -Infinity
        for (const a of squads) for (const b of squads) {
            if (a === b) continue
            const p = squadPosition(battle, a), q = squadPosition(battle, b), u = company.layout[a.id]!, v = company.layout[b.id]!
            worst = Math.max(worst, Math.hypot(p.x - q.x, p.y - q.y) - Math.hypot(u.forward - v.forward, u.lateral - v.lateral) - COMPANY.leash)
        }
        return worst
    }

    it('隊長交代で広がった小隊間の距離を、幟を瞬間移動させずに縮める', () => {
        const battle = makeBattle('424242')
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        const [first, second, ...others] = companySquads(battle, company.id)
        for (const other of others) leaveCompany(battle, other)
        const a = first!, b = second!
        const leader = battle.byId.get(a.leaderId)!, mate = battle.byId.get(b.leaderId)!
        const next = battle.members.get(a.id)!.find(s => s !== leader)!
        // 2小隊だけを残す。前の隊長は範囲の縁、幟を継ぐ兵はその6px外にいる。
        for (const sq of [a, b]) for (const s of battle.members.get(sq.id)!) {
            if (s !== mate && s !== next) { s.hp = 0; s.state = 'dead'; s.deathTime = battle.time }
        }
        const u = company.layout[a.id]!, v = company.layout[b.id]!
        const limit = Math.hypot(u.forward - v.forward, u.lateral - v.lateral) + COMPANY.leash
        leader.x = mate.x + limit; leader.y = mate.y
        next.x = leader.x + 6; next.y = leader.y
        const x = next.x
        orderMove(battle, a.id, { x: x + 80, y: next.y })
        orderMove(battle, b.id, { x: mate.x - 80, y: mate.y })
        updateBattle(battle, 1 / 30)
        expect(a.leaderId).toBe(next.id)
        expect(next.x).toBeLessThan(x)
        expect(next.x).toBeGreaterThan(x - 1)
        run(battle, 1)
        expect(overreach(battle, company.id)).toBeLessThan(1)
    })

    it('中隊長の小隊だけを遠くへ動かしても、ほかの小隊を置いて行かない', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        run(battle, .1)
        orderCompany(battle, company.id, 'hold')
        const head = battle.squadById.get(company.leaderSquadId)!
        const { fx, fy } = axes(battle.formations.player.facing)
        orderMove(battle, head.id, { x: head.center.x - fx * 400, y: head.center.y - fy * 400 })
        let worst = -Infinity
        for (let t = 0; t < 20; t += 1 / 30) { updateBattle(battle, 1 / 30); worst = Math.max(worst, overreach(battle, company.id)) }
        expect(worst).toBeLessThan(1)
    }, 60000)

    it('中隊のドラッグ中の矢印の先は、通れる地点なら指した地点に一致する', () => {
        const battle = makeBattle('424242')
        run(battle, .1)
        for (const company of battle.companies.filter(c => c.owner === 'player')) {
            const head = battle.squadById.get(company.leaderSquadId)!
            const from = squadPosition(battle, head)
            for (const [dx, dy] of [[150, 0], [0, 150], [-120, -80], [60, 200]]) {
                const point = { x: from.x + dx!, y: from.y + dy! }
                if (!battle.paths.passable(point.x, point.y)) continue
                const end = previewCompanyRoute(battle, company.id, { order: 'move', point })?.at(-1)
                if (!end) continue
                expect(Math.hypot(end.x - point.x, end.y - point.y)).toBeLessThan(1)
            }
        }
    })

    it('移動の矢印は、行き先を通り越して戻る線にならない', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        run(battle, .1)
        const head = battle.squadById.get(company.leaderSquadId)!
        const { fx, fy } = axes(battle.formations.player.facing)
        const from = squadPosition(battle, head)
        const command = { order: 'move', point: { x: from.x + fx * 120, y: from.y + fy * 120 } }
        const route = previewCompanyRoute(battle, company.id, command)!
        const destination = route.at(-1)!
        const ux = destination.x - from.x, uy = destination.y - from.y, length = Math.hypot(ux, uy)
        for (const p of route) expect(((p.x - from.x) * ux + (p.y - from.y) * uy) / length).toBeLessThanOrEqual(length + 1)
    })

    it('攻撃している小隊は、中隊から遠く離れた相手を追わない', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id)[0]!.type === 'infantry')!
        run(battle, .1)
        orderCompany(battle, company.id, 'hold')
        const [chaser] = companySquads(battle, company.id)
        const far = battle.squads.find(sq => sq.owner === 'cpu')!
        orderAttack(battle, chaser!.id, far.id)
        run(battle, 1 / 30)
        expect(chaser!.order === 'hold' || (chaser!.order === 'attack' && chaser!.targetSquadId !== far.id)).toBe(true)
    })

    it('中隊ごと遠くの敵の中隊を攻撃させると、構えに戻らず中隊ごと向かう', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        const enemy = battle.companies.find(c => c.owner === 'cpu')!
        run(battle, .1)
        orderCompanyAttack(battle, company.id, { companyId: enemy.id })
        const head = battle.squadById.get(company.leaderSquadId)!
        const start = { ...squadPosition(battle, head) }
        const toward = { ...companyPosition(battle, enemy) }
        run(battle, 6)
        const fighters = companySquads(battle, company.id).filter(sq => sq.type !== 'supply' && sq.type !== 'engineer')
        expect(fighters.every(sq => sq.order === 'attack')).toBe(true)
        const now = squadPosition(battle, head)
        expect(Math.hypot(now.x - start.x, now.y - start.y)).toBeGreaterThan(20)
        expect(Math.hypot(now.x - toward.x, now.y - toward.y)).toBeLessThan(Math.hypot(start.x - toward.x, start.y - toward.y))
    }, 60000)

    it('小隊に個別に遠くへの移動を指示しても、中隊の範囲の縁で止まる', () => {
        const battle = makeBattle('424242')
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        run(battle, .1)
        orderCompany(battle, company.id, 'hold')
        const stray = companySquads(battle, company.id).find(sq => sq.id !== company.leaderSquadId)!
        const { fx, fy } = axes(battle.formations.player.facing)
        orderMove(battle, stray.id, { x: stray.center.x - fx * 400, y: stray.center.y - fy * 400 })
        run(battle, 30)
        expect(overreach(battle, company.id)).toBeLessThan(1)
    }, 60000)

    it('中隊の1小隊が補給に戻ると、中隊ごと戻る。退却も中隊ごと', () => {
        const battle = makeBattle('424242')
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length >= 2)!
        const [first] = companySquads(battle, company.id)
        orderResupply(battle, first!.id)
        expect(companySquads(battle, company.id).every(sq => sq.order === 'resupply' && sq.depotId === first!.depotId)).toBe(true)
        orderRetreat(battle, first!.id)
        expect(companySquads(battle, company.id).every(sq => sq.order === 'retreat')).toBe(true)
    })

    it('全軍突撃で戦っても、どの軍のどの中隊の小隊も、中隊の範囲から出ない', () => {
        const battle = makeBattle('123456')
        const commander = createCpuCommander(battle)
        orderArmy(battle, 'player', 'charge')
        let worst = -Infinity
        for (let t = 0; t < 60 && !battle.winner; t += 1 / 30) {
            updateBattle(battle, 1 / 30); commander.update(1 / 30)
            for (const c of battle.companies) worst = Math.max(worst, overreach(battle, c.id))
        }
        // 倒れた隊長を近くの兵が継ぐときに旗の位置が少しずれる分だけ。
        expect(worst).toBeLessThan(8)
    }, 120000)
})

describe('中隊長', () => {
    const run = (battle: ReturnType<typeof makeBattle>, seconds: number) => { for (let t = 0; t < seconds; t += 1 / 30) updateBattle(battle, 1 / 30) }

    it('中隊のまん中の小隊の隊長が中隊長を兼ね、中隊の位置は中隊長の位置になる', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        for (const company of battle.companies) {
            const head = companyLeader(battle, company)!
            expect(head).toBeDefined()
            expect(company.squadIds).toContain(company.leaderSquadId)
            expect(battle.squadById.get(company.leaderSquadId)!.leaderId).toBe(head.id)
            expect(companyPosition(battle, company)).toBe(head)
        }
        // 3小隊が横に並ぶ歩兵の中隊では、まん中の小隊。
        const infantry = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length === 3 && companySquads(battle, c.id)[0]!.type === 'infantry')!
        const { rx, ry } = axes(battle.formations.player.facing)
        const order = companySquads(battle, infantry.id).sort((a, b) => (a.center.x * rx + a.center.y * ry) - (b.center.x * rx + b.center.y * ry))
        expect(infantry.leaderSquadId).toBe(order[1]!.id)
    })

    it('中隊長の小隊が全滅したら、残りの小隊から選び直す', () => {
        const battle = makeBattle('123456')
        run(battle, .1)
        const company = battle.companies.find(c => c.owner === 'player' && companySquads(battle, c.id).length === 3)!
        const first = company.leaderSquadId
        for (const s of battle.members.get(first)!) { s.hp = 0; s.state = 'dead'; s.deathTime = battle.time }
        run(battle, 1 / 30)
        expect(company.leaderSquadId).not.toBe(first)
        expect(company.squadIds).toContain(company.leaderSquadId)
    })
})

describe('開戦前の中隊の位置', () => {
    it('時間が止まっている開戦前でも、中隊の位置は中隊の小隊のまん中にあり、中隊どうしで重ならない', () => {
        const battle = makeBattle('123456')
        const at = battle.companies.filter(c => c.owner === 'player').map(c => {
            const squads = companySquads(battle, c.id)
            const p = companyPosition(battle, c)
            // 中隊長を出す小隊の兵のまん中。
            const members = battle.members.get(c.leaderSquadId)!
            const cx = members.reduce((sum, s) => sum + s.x, 0) / members.length, cy = members.reduce((sum, s) => sum + s.y, 0) / members.length
            expect(squads.map(sq => sq.id)).toContain(c.leaderSquadId)
            expect(Math.hypot(p.x - cx, p.y - cy)).toBeLessThan(1)
            return p
        })
        for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) expect(Math.hypot(at[i]!.x - at[j]!.x, at[i]!.y - at[j]!.y)).toBeGreaterThan(20)
        // 編成し直しても同じ。
        redeployArmy(battle, 'player', presetDeployment('combined', 'field', 'player'))
        const points = battle.companies.filter(c => c.owner === 'player').map(c => companyPosition(battle, c))
        for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) expect(Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y)).toBeGreaterThan(20)
    })
})
