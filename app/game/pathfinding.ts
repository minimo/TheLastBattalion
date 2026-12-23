import { TILE_PX } from './constants'
import { getCellHeight, PLAYABLE_GRID_MIN, PLAYABLE_GRID_MAX } from './playableArea'
import { getSlopeRouteMultiplier, getTileCost, type Mobility } from './terrain'
import type { Point } from '../types/game'

const W = PLAYABLE_GRID_MAX - PLAYABLE_GRID_MIN + 1
const key = (x: number, y: number) => (y - PLAYABLE_GRID_MIN) * W + x - PLAYABLE_GRID_MIN
const inside = (x: number, y: number) => x >= PLAYABLE_GRID_MIN && x <= PLAYABLE_GRID_MAX && y >= PLAYABLE_GRID_MIN && y <= PLAYABLE_GRID_MAX
const DX = [-1, -1, -1, 0, 0, 1, 1, 1]
const DY = [-1, 0, 1, -1, 1, -1, 0, 1]

interface PathNode {
    cell: number
    tile: number
    height: number
    g: number
    priority: number
    parent: number
    closed: boolean
}

// 同期探索の作業領域。マップや返却する経路は保持しない。長い迂回が発生しても再利用分は制限する。
const cells = new Array<PathNode | undefined>(W * W)
const pool: PathNode[] = []
const open: PathNode[] = []
const POOL_LIMIT = 4096

function push(node: PathNode) {
    let i = open.length
    while (i > 0) {
        const parent = (i - 1) >> 1
        if (open[parent]!.priority <= node.priority) break
        open[i] = open[parent]!
        i = parent
    }
    open[i] = node
}

function pop() {
    const top = open[0]!, last = open.pop()!
    if (open.length) {
        let i = 0
        while (2 * i + 1 < open.length) {
            let child = 2 * i + 1
            if (child + 1 < open.length && open[child + 1]!.priority < open[child]!.priority) child++
            if (last.priority <= open[child]!.priority) break
            open[i] = open[child]!
            i = child
        }
        open[i] = last
    }
    return top
}

/** 終点から方向が変わるマスだけを拾い、始点・終点の端数を保つ。 */
function trace(end: PathNode, startWX: number, startWY: number, endWX: number, endWY: number) {
    const path: Point[] = [{ x: endWX, y: endWY }]
    let node = end, direction = end.cell - end.parent
    while (node.parent >= 0) {
        const step = node.cell - node.parent
        if (step !== direction) {
            path.push({ x: (node.cell % W + PLAYABLE_GRID_MIN) * TILE_PX, y: (Math.floor(node.cell / W) + PLAYABLE_GRID_MIN) * TILE_PX })
            direction = step
        }
        node = cells[node.parent]!
    }
    path.push({ x: startWX, y: startWY })
    return path.reverse()
}

/** A*経路探索。グリッド座標で探索し、ワールド座標のウェイポイント配列を返す。 */
export function findPath(mapGrid: number[][], startWX: number, startWY: number, endWX: number, endWY: number, mobility: Mobility = 'foot'): Point[] {
    const sx = Math.round(startWX / TILE_PX), sy = Math.round(startWY / TILE_PX)
    const ex = Math.round(endWX / TILE_PX), ey = Math.round(endWY / TILE_PX)
    const direct = () => [{ x: startWX, y: startWY }, { x: endWX, y: endWY }]
    if (!inside(sx, sy) || !inside(ex, ey)) return direct()
    if (sx === ex && sy === ey) return [{ x: endWX, y: endWY }]
    // 追跡先が柵や深い川に重なる場合、終点へ入る最後の一歩がない。全域を調べず従来の直線を返す。
    // 始点が通行不可でも隣へ出られる場合があるので、ここでは終点だけを見る。
    const goalCost = getTileCost(mapGrid, ex, ey, mobility)
    if (!Number.isFinite(goalCost)) return direct()

    // 地形・標高を読むのは探索中に触れたマスごとに一度だけ。次の探索では建設や移動種別の変更を反映する。
    let used = 0
    function read(x: number, y: number) {
        const k = key(x, y)
        const existing = cells[k]
        if (existing) return existing
        const node = pool[used] ??= { cell: 0, tile: 0, height: 0, g: Infinity, priority: 0, parent: -1, closed: false }
        used++
        node.cell = k
        node.tile = x === ex && y === ey ? goalCost : getTileCost(mapGrid, x, y, mobility)
        node.height = getCellHeight(mapGrid, x, y)
        node.g = Infinity
        node.parent = -1
        node.closed = false
        cells[k] = node
        return node
    }

    try {
        const goal = key(ex, ey)
        const start = read(sx, sy)
        start.g = start.priority = 0
        push(start)
        while (open.length) {
            const cur = pop()
            if (cur.cell === goal) return trace(cur, startWX, startWY, endWX, endWY)
            cur.closed = true
            const cx = cur.cell % W + PLAYABLE_GRID_MIN, cy = Math.floor(cur.cell / W) + PLAYABLE_GRID_MIN
            for (let d = 0; d < 8; d++) {
                const dx = DX[d]!, dy = DY[d]!, nx = cx + dx, ny = cy + dy
                if (!inside(nx, ny)) continue
                const next = read(nx, ny)
                if (next.closed || !Number.isFinite(next.tile)) continue
                const diagonal = dx !== 0 && dy !== 0
                if (diagonal && (!Number.isFinite(read(nx, cy).tile) || !Number.isFinite(read(cx, ny).tile))) continue
                const base = diagonal ? 1.414 : 1
                const slope = getSlopeRouteMultiplier(next.height - cur.height, base * TILE_PX)
                const g = cur.g + base * next.tile * slope
                if (g >= next.g) continue
                next.g = g
                // 従来と同じ経路を選ぶため、登録後の改善では親と実コストだけを変え、ヒープの優先度を保つ。
                if (next.parent < 0) {
                    const ax = Math.abs(nx - ex), ay = Math.abs(ny - ey)
                    next.priority = g + (Math.max(ax, ay) + (1.414 - 1) * Math.min(ax, ay))
                    push(next)
                }
                next.parent = cur.cell
            }
        }
        return direct()
    } finally {
        for (let i = 0; i < used; i++) cells[pool[i]!.cell] = undefined
        open.length = 0
        if (used > POOL_LIMIT) pool.length = POOL_LIMIT
    }
}
