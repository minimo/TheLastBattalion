import { PLAYABLE_MIN, PLAYABLE_SIZE } from './playableArea'
import type { Army, Soldier } from '../types/game'

const PADDING = 64
export type SearchBounds = { minX: number; maxX: number; minY: number; maxY: number }

/** 兵士の近傍検索用の一様グリッド。毎ティック作り直す（連結リスト方式）。 */
export function createSpatialHash(cellSize = 16) {
    const min = PLAYABLE_MIN - PADDING
    const cols = Math.ceil((PLAYABLE_SIZE + PADDING * 2) / cellSize)
    const head = new Int32Array(cols * cols)
    // 所属はティック中に変わらない。混在するセルでは元の連結リストの順を保つ。
    const byArmy = { player: new Int32Array(head.length), cpu: new Int32Array(head.length) }
    // Most of the map is empty. Only clear cells used on the previous tick.
    head.fill(-1)
    byArmy.player.fill(-1)
    byArmy.cpu.fill(-1)
    const occupied: number[] = []
    let nextInArmy = new Int32Array(1024)
    let next = new Int32Array(1024)
    let items: Soldier[] = []
    // 押し合い中だけ密な配列から位置を読む。移動後の兵はその場で書き戻し、セルの順番は固定する。
    let positions = new Float64Array(0)
    let tracking = false
    const cellOf = (v: number) => Math.max(0, Math.min(cols - 1, Math.floor((v - min) / cellSize)))
    return {
        rebuild(soldiers: Soldier[], trackPositions = false) {
            tracking = trackPositions
            for (let i = 0; i < occupied.length; i++) {
                const c = occupied[i]!
                head[c] = byArmy.player[c] = byArmy.cpu[c] = -1
            }
            occupied.length = 0
            if (next.length < soldiers.length) {
                next = new Int32Array(soldiers.length * 2)
                nextInArmy = new Int32Array(next.length)
            }
            if (tracking && positions.length < soldiers.length * 2) positions = new Float64Array(next.length * 2)
            items = soldiers
            for (let i = 0; i < soldiers.length; i++) {
                const s = soldiers[i]!
                if (s.state === 'dead') continue
                if (tracking) {
                    positions[i * 2] = s.x
                    positions[i * 2 + 1] = s.y
                }
                const c = cellOf(s.y) * cols + cellOf(s.x)
                const army = byArmy[s.owner]
                nextInArmy[i] = army[c]!
                army[c] = i
                if (head[c] === -1) occupied.push(c)
                next[i] = head[c]!
                head[c] = i
            }
        },
        /** 半径内（セル単位の近似）の兵士を列挙する。visitがtrueを返すと打ち切る。 */
        forEachNear(x: number, y: number, radius: number, visit: (soldier: Soldier) => boolean | void) {
            const x0 = cellOf(x - radius), x1 = cellOf(x + radius), y0 = cellOf(y - radius), y1 = cellOf(y + radius)
            for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
                for (let i = head[cy * cols + cx]!; i !== -1; i = next[i]!) {
                    if (visit(items[i]!)) return
                }
            }
        },
        /**
         * 半径内（セル単位の近似）の兵士を out に入れ、その数を返す。順番は forEachNear と同じ。
         * 兵ごとに毎ステップ呼ぶ処理では、近くの兵1人ごとに関数を呼ぶ手間が重いので、配列に取ってから回す。
         */
        collectNear(x: number, y: number, radius: number, out: Soldier[], owner?: Army, bounds?: SearchBounds) {
            // Intersect before rounding to cells. Clipping never changes the
            // order of tied targets within the remaining rows.
            const left = bounds ? Math.max(x - radius, bounds.minX) : x - radius
            const right = bounds ? Math.min(x + radius, bounds.maxX) : x + radius
            const top = bounds ? Math.max(y - radius, bounds.minY) : y - radius
            const bottom = bounds ? Math.min(y + radius, bounds.maxY) : y + radius
            if (left > right || top > bottom) return 0
            const x0 = cellOf(left), x1 = cellOf(right), y0 = cellOf(top), y1 = cellOf(bottom)
            const first = owner === undefined ? head : byArmy[owner]
            const link = owner === undefined ? next : nextInArmy
            let count = 0
            for (let cy = y0; cy <= y1; cy++) {
                const end = cy * cols + x1
                for (let c = cy * cols + x0; c <= end; c++) {
                    for (let i = first[c]!; i !== -1; i = link[i]!) out[count++] = items[i]!
                }
            }
            return count
        },
        /** rebuild で位置を記録した場合、移動と押し合いが完了した兵から順に呼ぶ。 */
        updatePosition(index: number, s: Soldier) {
            positions[index * 2] = s.x
            positions[index * 2 + 1] = s.y
        },
        /** 押し合いの候補。セルはティック先頭の配置、距離は移動後の最新位置で調べる。 */
        collectContacts(s: Soldier, radius: number, reach: number, out: Soldier[], owner?: Army, distances2?: number[]) {
            const first = owner === undefined ? head : byArmy[owner]
            const link = owner === undefined ? next : nextInArmy
            const x = s.x, y = s.y, reach2 = reach * reach
            const x0 = cellOf(x - radius), x1 = cellOf(x + radius), y0 = cellOf(y - radius), y1 = cellOf(y + radius)
            let count = 0
            for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
                for (let i = first[cy * cols + cx]!; i !== -1; i = link[i]!) {
                    const dx = x - (tracking ? positions[2 * i]! : items[i]!.x)
                    const dx2 = dx * dx
                    if (dx2 >= reach2) continue
                    const dy = y - (tracking ? positions[2 * i + 1]! : items[i]!.y)
                    const d2 = dx2 + dy * dy
                    if (d2 >= reach2 || items[i] === s) continue
                    if (distances2) distances2[count] = d2
                    out[count++] = items[i]!
                }
            }
            return count
        },
    }
}
export type SpatialHash = ReturnType<typeof createSpatialHash>
