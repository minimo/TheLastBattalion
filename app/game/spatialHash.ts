import { PLAYABLE_MIN, PLAYABLE_SIZE } from './playableArea'
import type { Army, Soldier } from '../types/game'

const PADDING = 64

/** 兵士の近傍検索用の一様グリッド。毎ティック作り直す（連結リスト方式）。 */
export function createSpatialHash(cellSize = 16) {
    const min = PLAYABLE_MIN - PADDING
    const cols = Math.ceil((PLAYABLE_SIZE + PADDING * 2) / cellSize)
    const head = new Int32Array(cols * cols)
    // 所属はティック中に変わらない。混在するセルでは元の連結リストの順を保つ。
    const armies = new Uint8Array(cols * cols)
    let next = new Int32Array(1024)
    let items: Soldier[] = []
    const cellOf = (v: number) => Math.max(0, Math.min(cols - 1, Math.floor((v - min) / cellSize)))
    return {
        rebuild(soldiers: Soldier[]) {
            head.fill(-1)
            armies.fill(0)
            if (next.length < soldiers.length) next = new Int32Array(soldiers.length * 2)
            items = soldiers
            for (let i = 0; i < soldiers.length; i++) {
                const s = soldiers[i]!
                if (s.state === 'dead') continue
                const c = cellOf(s.y) * cols + cellOf(s.x)
                armies[c] = armies[c]! | (s.owner === 'player' ? 1 : 2)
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
        collectNear(x: number, y: number, radius: number, out: Soldier[], owner?: Army) {
            const x0 = cellOf(x - radius), x1 = cellOf(x + radius), y0 = cellOf(y - radius), y1 = cellOf(y + radius)
            const wanted = owner === undefined ? 3 : owner === 'player' ? 1 : 2
            let count = 0
            for (let cy = y0; cy <= y1; cy++) {
                const end = cy * cols + x1
                for (let c = cy * cols + x0; c <= end; c++) {
                    if (!(armies[c]! & wanted)) continue
                    for (let i = head[c]!; i !== -1; i = next[i]!) {
                        const soldier = items[i]!
                        if (owner === undefined || soldier.owner === owner) out[count++] = soldier
                    }
                }
            }
            return count
        },
        /** 押し合いの候補。セルはティック先頭の配置、距離は移動後の最新位置で調べる。 */
        collectContacts(s: Soldier, radius: number, reach: number, out: Soldier[]) {
            const x = s.x, y = s.y, reach2 = reach * reach
            const x0 = cellOf(x - radius), x1 = cellOf(x + radius), y0 = cellOf(y - radius), y1 = cellOf(y + radius)
            let count = 0
            for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
                for (let i = head[cy * cols + cx]!; i !== -1; i = next[i]!) {
                    const other = items[i]!
                    if (other === s) continue
                    const dx = x - other.x, dy = y - other.y
                    if (dx * dx + dy * dy < reach2) out[count++] = other
                }
            }
            return count
        },
    }
}
export type SpatialHash = ReturnType<typeof createSpatialHash>
