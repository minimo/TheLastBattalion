/**
 * 地面の区画の一辺（網目の数）。
 * 網目は細かく（MESH_STEP）、戦場を見渡すと1つが画面の1画素より小さくなって描画が重いので、遠い区画は網目を1つおきに間引く。
 */
const TERRAIN_CHUNK = 64

/**
 * 区画の外周は粗い網でも全頂点を通る。辺の中点を間引いた三角形だけを分割し、
 * 隣の区画の詳細度にかかわらず継ぎ目を閉じる。各間隔は1または2。
 */
export function terrainIndices(xs: number[], ys: number[], size: number) {
    const indices: number[] = []
    const triangle = (a: number, b: number, c: number, splitAB: boolean, splitAC: boolean) => {
        if (splitAB) {
            const mid = (a + b) / 2
            indices.push(mid, b, c)
            b = mid
        }
        if (splitAC) {
            const mid = (a + c) / 2
            indices.push(mid, b, c)
            c = mid
        }
        indices.push(a, b, c)
    }
    for (let j = 1; j < ys.length; j++) for (let i = 1; i < xs.length; i++) {
        const x = xs[i - 1]!, y = ys[j - 1]!, dx = xs[i]! - x, dy = ys[j]! - y
        const p = y * size + x, q = p + dx, r = p + size * dy, t = r + dx
        if (dx === 1 && dy === 1) indices.push(p, r, q, t, q, r)
        else {
            triangle(p, r, q, dy === 2 && i === 1, dx === 2 && j === 1)
            triangle(t, q, r, dy === 2 && i === xs.length - 1, dx === 2 && j === ys.length - 1)
        }
    }
    return indices
}

/** 地図の標高や兵の位置に依存しない。メッシュの幅が同じ間は再戦でも共有する。 */
export function createTerrainLayout(size: number) {
    const bounds = [0]
    for (let b = 1 + TERRAIN_CHUNK; b < size - 1 - TERRAIN_CHUNK / 2; b += TERRAIN_CHUNK) bounds.push(b)
    bounds.push(size - 1)
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k)
    const kept = (stops: number[]) => stops.filter(i => i % 2 === 1 || i === 0 || i === size - 1)
    const chunks = []
    for (let cj = 0; cj < bounds.length - 1; cj++) for (let ci = 0; ci < bounds.length - 1; ci++) {
        const xs = range(bounds[ci]!, bounds[ci + 1]!), ys = range(bounds[cj]!, bounds[cj + 1]!)
        const endX = xs[xs.length - 1]!, endY = ys[ys.length - 1]!
        // WebGL の primitive restart 用に 65535 は予約する。
        const Index = endY * size + endX >= 65535 ? Uint32Array : Uint16Array
        const fine = new Index((endX - xs[0]!) * (endY - ys[0]!) * 6)
        let n = 0
        for (let y = ys[0]!; y < endY; y++) for (let x = xs[0]!; x < endX; x++) {
            const p = y * size + x, r = p + size
            fine[n++] = p; fine[n++] = r; fine[n++] = p + 1
            fine[n++] = r + 1; fine[n++] = p + 1; fine[n++] = r
        }
        const coarse = new Index(terrainIndices(kept(xs), kept(ys), size))
        chunks.push({ startX: xs[0]!, startY: ys[0]!, endX, endY, fine, coarse })
    }
    return { size, chunks }
}
export type TerrainLayout = ReturnType<typeof createTerrainLayout>
