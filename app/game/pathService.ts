import { TILE, TILE_PX } from './constants'
import { findPath } from './pathfinding'
import { getCellHeight, getConstructionTile, getPlayableTile, PLAYABLE_GRID_MAX, PLAYABLE_GRID_MIN } from './playableArea'
import { getSlopeCostMultiplier, getSlopeRouteMultiplier, getTileCost, type Mobility } from './terrain'
import type { Point } from '../types/game'

const CACHE_LIMIT = 40000
/** 使い回すために覚えておくコスト場の数の上限（1つが戦場の全マス分の大きさ）。 */
const BUILT_FIELD_LIMIT = 32
/**
 * 建設物の柵（拠点の柵・バリケード）は通れないが、経路選びではとても遠回りな道として扱う。
 * 迂回路があればそちらを通り、なければ柵へ向かって詰まった兵が柵を壊しにかかる。
 */
const CONSTRUCTION_WALL_ROUTE_COST = 60
const MOBILITIES: Mobility[] = ['foot', 'mounted']
const W = PLAYABLE_GRID_MAX - PLAYABLE_GRID_MIN + 1
const DIRS: [number, number, number][] = [
    [-1, -1, 1.414], [-1, 0, 1], [-1, 1, 1.414],
    [0, -1, 1], [0, 1, 1],
    [1, -1, 1.414], [1, 0, 1], [1, 1, 1.414],
]
const DIR_X = DIRS.map(d => d[0]), DIR_Y = DIRS.map(d => d[1]), DIR_BASE = DIRS.map(d => d[2])
const inside = (x: number, y: number) => x >= PLAYABLE_GRID_MIN && x <= PLAYABLE_GRID_MAX && y >= PLAYABLE_GRID_MIN && y <= PLAYABLE_GRID_MAX
const index = (x: number, y: number) => (y - PLAYABLE_GRID_MIN) * W + x - PLAYABLE_GRID_MIN

/** 同じ目的地へ向かう兵が、前の兵の探索を途中から続ける。確定済みのマスは1ビットずつ持つ。 */
interface CostField {
    cost: Float32Array
    buckets: (number[] | undefined)[]
    cursor: number
    done: Uint32Array
}
const settled = (field: CostField, cell: number) => (field.done[cell >>> 5]! & (1 << (cell & 31))) !== 0

/**
 * 数千の兵士で経路を共有するための窓口。
 * 戦略目標（敵本陣の攻撃地点・自陣の集合地点）へは、no-life-kingのA*と同じ移動コスト
 * （getTileCost×坂の割り増し・8方向・斜めは角の柵を跨がない）で目的地から必要な範囲まで累積コストを計算し、
 * 川を渡る速さが違うので、コスト場は徒歩と騎乗で別に持つ。
 * 既に探索した範囲の兵はそこから即座に経路を辿る。臨時の目的地（追跡中の迂回など）はA*（findPath）を回数制限付きで使う。
 * 経路配列は読み取り専用として複数の兵士が共有する。
 */
export function createPathService(grid: number[][]) {
    /** 移動できるか（通行不可はInfinity）と、経路選びに使うコスト。 */
    const tileCost = { foot: new Float32Array(W * W), mounted: new Float32Array(W * W) }
    const routeCost = { foot: new Float32Array(W * W), mounted: new Float32Array(W * W) }
    /** 立ち止まれる陸地か（川・柵でない）。 */
    const dry = new Uint8Array(W * W)
    const height = new Float32Array(W * W)
    const readCell = (x: number, y: number) => {
        const i = index(x, y)
        const tile = getPlayableTile(grid, x, y)
        const wall = tile === TILE.WALL && getConstructionTile(grid, x, y) === TILE.WALL
        for (const m of MOBILITIES) {
            tileCost[m][i] = getTileCost(grid, x, y, m, tile)
            routeCost[m][i] = wall ? CONSTRUCTION_WALL_ROUTE_COST : tileCost[m][i]!
        }
        dry[i] = Number.isFinite(tileCost.foot[i]!) && tile !== TILE.WATER ? 1 : 0
        height[i] = getCellHeight(grid, x, y)
    }
    for (let y = PLAYABLE_GRID_MIN; y <= PLAYABLE_GRID_MAX; y++) for (let x = PLAYABLE_GRID_MIN; x <= PLAYABLE_GRID_MAX; x++) readCell(x, y)
    /** 地形が変わるたびに増える版。古い版で作った連結領域は使うときに作り直す。 */
    let version = 0
    /** 歩いて行き来できるマスのまとまりの番号（通れないマスは-1）と、いちばん大きいまとまり。地形が変わったら使うときに作り直す。 */
    const regions = new Int32Array(W * W)
    let mainRegion = -1, regionVersion = -1
    const buildRegions = () => {
        regions.fill(-1)
        const open = tileCost.foot
        let next = 0, largest = 0
        for (let start = 0; start < W * W; start++) {
            if (regions[start] !== -1 || !Number.isFinite(open[start]!)) continue
            const stack = [start]
            let size = 0
            regions[start] = next
            while (stack.length) {
                const k = stack.pop()!
                size++
                const x = k % W + PLAYABLE_GRID_MIN, y = Math.floor(k / W) + PLAYABLE_GRID_MIN
                for (const [dx, dy] of DIRS) {
                    const nx = x + dx, ny = y + dy
                    if (!inside(nx, ny)) continue
                    const n = index(nx, ny)
                    if (regions[n] !== -1 || !Number.isFinite(open[n]!)) continue
                    // 斜めの歩みは角の通行不可セルを跨がない（経路と同じ規則）。
                    if (dx !== 0 && dy !== 0 && (!Number.isFinite(open[index(nx, y)]!) || !Number.isFinite(open[index(x, ny)]!))) continue
                    regions[n] = next
                    stack.push(n)
                }
            }
            if (size > largest) { largest = size; mainRegion = next }
            next++
        }
        regionVersion = version
    }
    const regionAt = (p: Point) => {
        if (regionVersion !== version) buildRegions()
        const gx = Math.round(p.x / TILE_PX), gy = Math.round(p.y / TILE_PX)
        return inside(gx, gy) ? regions[index(gx, gy)]! : -1
    }
    /** from → to へ1歩進むコスト（findPathと同じ: 距離×地形×坂）。 */
    const stepCost = (route: Float32Array, from: number, to: number, base: number) =>
        base * route[to]! * getSlopeRouteMultiplier(height[to]! - height[from]!, base * TILE_PX)
    /** マス中心の高さを双線形補間した地面の高さ。 */
    const groundAt = (x: number, y: number) => {
        const fx = Math.max(PLAYABLE_GRID_MIN, Math.min(PLAYABLE_GRID_MAX - 1e-3, x / TILE_PX))
        const fy = Math.max(PLAYABLE_GRID_MIN, Math.min(PLAYABLE_GRID_MAX - 1e-3, y / TILE_PX))
        const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy
        const i = index(ix, iy)
        const top = height[i]! + (height[i + 1]! - height[i]!) * tx
        const bottom = height[i + W]! + (height[i + W + 1]! - height[i + W]!) * tx
        return top + (bottom - top) * ty
    }
    const fields = new Map<string, { goal: Point; searches: Partial<Record<Mobility, CostField>> }>()
    const cache = new Map<string, Point[]>()
    const pending = new Map<string, { gx: number; gy: number; goal: Point; mobility: Mobility }>()

    /**
     * 作ったコスト場（目的地のマスと移動の種類ごと）。コスト場は目的地のマスだけで決まるので、
     * 同じ地点へ向かう別の目標（同じ中隊の小隊など）は作り直さずに使い回す。地形が変わったら捨てる。
     */
    const builtFields = new Map<string, CostField>()
    const buildField = (goal: Point, mobility: Mobility) => {
        const gx = Math.round(goal.x / TILE_PX), gy = Math.round(goal.y / TILE_PX)
        const key = `${mobility}:${gx},${gy}`
        const existing = builtFields.get(key)
        if (existing) return existing
        if (builtFields.size >= BUILT_FIELD_LIMIT) builtFields.clear()
        const cost = new Float32Array(W * W).fill(Infinity)
        const buckets: CostField['buckets'] = []
        if (inside(gx, gy)) {
            cost[index(gx, gy)] = 0
            buckets[0] = [index(gx, gy)]
        }
        const field = { cost, buckets, cursor: 0, done: new Uint32Array(Math.ceil(W * W / 32)) }
        builtFields.set(key, field)
        return field
    }
    /** 目的地から逆向きにDijkstra。移動コストは正なので、出発マスの確定時に下り経路も確定している。 */
    const expandField = (field: CostField, route: Float32Array, start: number, budget = Infinity) => {
        const { cost, buckets, done } = field
        if (settled(field, start)) return true
        // 1歩のコストは地形・坂・斜め移動を含めて必ず1以上。区間 [n, n+1) のマスから
        // 同一区間の別のマスを改善することはない。小数部は保持し、処理順だけを整数部でまとめる。
        while (field.cursor < buckets.length) {
            const bucket = buckets[field.cursor]
            if (!bucket?.length) {
                buckets[field.cursor++] = undefined
                continue
            }
            if (budget-- <= 0) return false
            const k = bucket.pop()!
            if (settled(field, k)) continue
            done[k >>> 5] = done[k >>> 5]! | (1 << (k & 31))
            // 戦場の全マスを8方向に調べるので、マスの番号のまま計算する（配列の分解や座標への戻しを挟まない）。
            const kx = k % W, ky = (k - kx) / W
            for (let d = 0; d < 8; d++) {
                const dx = DIR_X[d]!, dy = DIR_Y[d]!
                const lx = kx + dx, ly = ky + dy
                if (lx < 0 || lx >= W || ly < 0 || ly >= W) continue
                const c = ly * W + lx
                if (settled(field, c) || !Number.isFinite(route[c]!)) continue
                // c → n の斜め移動が角の通行不可セルを跨がないこと（findPathと同じ規則）
                if (dx !== 0 && dy !== 0 && (!Number.isFinite(route[c - dx]!) || !Number.isFinite(route[c - dy * W]!))) continue
                // 格納後の Float32 と同じ値で区間を選ぶ。異なる区間に移った古い候補は確定済みの判定で除く。
                const previous = cost[c]!
                // 坂の倍率は1以上。平坦でも更新できないマスの勾配を計算しない。
                if (cost[k]! + DIR_BASE[d]! * route[k]! >= previous) continue
                const next = Math.fround(cost[k]! + stepCost(route, c, k, DIR_BASE[d]!))
                if (next >= previous) continue
                cost[c] = next
                const band = Math.floor(next)
                if (band !== Math.floor(previous)) (buckets[band] ??= []).push(c)
            }
            // 次の兵がこのマスを経由できるよう、周囲への更新を済ませてから中断する。
            if (k === start) break
        }
        return true
    }

    /** コスト場を下りながら経路を作り、findPathと同様に同方向の中間点を省く。 */
    const trace = (cost: Float32Array, route: Float32Array, sx: number, sy: number, goal: Point): Point[] | undefined => {
        if (!inside(sx, sy) || !Number.isFinite(cost[index(sx, sy)]!)) return undefined
        const path: Point[] = [{ x: sx * TILE_PX, y: sy * TILE_PX }]
        let x = sx, y = sy, direction = -1
        for (let steps = 1; steps < W * 4; steps++) {
            const from = index(x, y)
            if (cost[from]! <= 0) break
            let best = Infinity, chosen = -1
            for (let d = 0; d < 8; d++) {
                const dx = DIR_X[d]!, dy = DIR_Y[d]!, nx = x + dx, ny = y + dy
                if (!inside(nx, ny)) continue
                const n = index(nx, ny)
                if (!Number.isFinite(cost[n]!)) continue
                if (dx !== 0 && dy !== 0 && (!Number.isFinite(route[from + dx]!) || !Number.isFinite(route[from + dy * W]!))) continue
                const total = stepCost(route, from, n, DIR_BASE[d]!) + cost[n]!
                if (total < best) { best = total; chosen = d }
            }
            if (chosen < 0) break
            if (direction !== -1 && chosen !== direction) path.push({ x: x * TILE_PX, y: y * TILE_PX })
            direction = chosen
            x += DIR_X[chosen]!
            y += DIR_Y[chosen]!
        }
        path.push({ ...goal })
        return path
    }

    return {
        /** 戦略目標を登録する。コスト場は初めて経路を求めたときに作る。 */
        addGoal(goalKey: string, goal: Point) {
            if (!fields.has(goalKey)) fields.set(goalKey, { goal: { ...goal }, searches: {} })
        },
        /** 布陣中に逆探索の一部だけ進める。経路や命令は確定せず、開戦後は同じキューから続ける。 */
        prepare(goalKey: string, from: Point, mobility: Mobility, budget: number) {
            const field = fields.get(goalKey)
            const x = Math.round(from.x / TILE_PX), y = Math.round(from.y / TILE_PX)
            if (!field || !inside(x, y)) return true
            const route = routeCost[mobility], start = index(x, y)
            if (!Number.isFinite(route[start]!)) return true
            const search = field.searches[mobility] ??= buildField(field.goal, mobility)
            return expandField(search, route, start, budget)
        },
        /** 建設物の完成・破壊でマスの地形が変わったら読み直す。コスト場は使うときに順次作り直す。 */
        refresh(cells: { gx: number; gy: number }[]) {
            for (const { gx, gy } of cells) if (inside(gx, gy)) readCell(gx, gy)
            version++
            cache.clear()
            pending.clear()
            builtFields.clear()
            // 再利用しない目標にも、変更前の探索キューとコスト場を残さない。
            for (const field of fields.values()) field.searches = {}
        },
        /** ワールド座標が立ち止まれる陸地（川・柵でない）か。布陣・集合地点・直進できるかの判定に使う。 */
        passable(x: number, y: number) {
            const gx = Math.round(x / TILE_PX), gy = Math.round(y / TILE_PX)
            return inside(gx, gy) && dry[index(gx, gy)] === 1
        },
        /** ワールド座標へ踏み込めるか（柵でなければ、川の中でもよい）。 */
        walkable(x: number, y: number) {
            const gx = Math.round(x / TILE_PX), gy = Math.round(y / TILE_PX)
            return inside(gx, gy) && Number.isFinite(tileCost.foot[index(gx, gy)]!)
        },
        /** 2点の間を歩いて行き来できるか（柵を壊さずに道がつながっているか）。 */
        connected(a: Point, b: Point) {
            const region = regionAt(a)
            return region !== -1 && region === regionAt(b)
        },
        /** 地点が戦場の大部分から柵で閉ざされた所（または柵の上）にあるか。 */
        enclosed(p: Point) {
            return regionAt(p) !== mainRegion
        },
        /**
         * 坂による移動速度の倍率（1以下）。(dx, dy) の向きへ進むときの地面の勾配から求める。
         * 経路選びの重み付けは含めず、実際に坂を進む遅さだけを表す。
         */
        slopeSpeed(x: number, y: number, dx: number, dy: number) {
            const length = Math.hypot(dx, dy)
            if (length < 1e-6) return 1
            const probe = 4
            const rise = groundAt(x + dx / length * probe, y + dy / length * probe) - groundAt(x, y)
            return 1 / getSlopeCostMultiplier(rise, probe)
        },
        /** 使わなくなった目標を破棄する（部隊の移動先が変わったときなど）。 */
        dropGoal(goalKey: string) {
            fields.delete(goalKey)
        },
        request(x: number, y: number, goal: Point, goalKey: string, mobility: Mobility = 'foot'): Point[] | undefined {
            const gx = Math.round(x / TILE_PX), gy = Math.round(y / TILE_PX)
            const key = `${mobility}:${gx},${gy}>${goalKey}`
            const hit = cache.get(key)
            if (hit) return hit
            if (cache.size > CACHE_LIMIT) cache.clear()
            const field = fields.get(goalKey)
            if (field) {
                // 目的地からの逆探索では通行不能な始点を確定できない。建設物の柵は迂回用の
                // 有限コストを持つので、歩行判定ではなく経路選択用のコストで判定する。
                const route = routeCost[mobility]
                let path: Point[] | undefined
                if (inside(gx, gy) && Number.isFinite(route[index(gx, gy)]!)) {
                    const search = field.searches[mobility] ??= buildField(field.goal, mobility)
                    expandField(search, route, index(gx, gy))
                    path = trace(search.cost, route, gx, gy, field.goal)
                }
                path ??= [{ x: gx * TILE_PX, y: gy * TILE_PX }, { ...field.goal }]
                cache.set(key, path)
                return path
            }
            if (!pending.has(key)) pending.set(key, { gx, gy, goal: { ...goal }, mobility })
            return undefined
        },
        process(budget: number) {
            for (const [key, job] of pending) {
                if (budget-- <= 0) break
                pending.delete(key)
                cache.set(key, findPath(grid, job.gx * TILE_PX, job.gy * TILE_PX, job.goal.x, job.goal.y, job.mobility))
            }
        },
        get pendingCount() { return pending.size },
    }
}
export type PathService = ReturnType<typeof createPathService>
