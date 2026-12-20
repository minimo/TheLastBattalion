/** 境界は基準視点のワールド座標。margin はズーム時の頻繁な切り替えを防ぐ幅。 */
interface DetailPolicy { distances: readonly number[]; margin: number }
export const LOD = {
    terrain: { distances: [1300], margin: 60 },
    woodland: { distances: [380, 800, 1200], margin: 40 },
    broadleaf: { distances: [120, 520, 1100], margin: 40 },
    dead: { distances: [650], margin: 50 },
    bridge: { distances: [490], margin: 30 },
    rock: { distances: [600], margin: 50 },
    building: { distances: [820], margin: 65 },
} as const satisfies Record<string, DetailPolicy>

/** 0 が精細。カメラのジャンプや画質の変更時には一度で複数段階を移動できる。 */
export function detailLevel(policy: DetailPolicy, distance: number, previous: number, scale: number) {
    let level = 0
    for (const limit of policy.distances) {
        const threshold = limit + (previous > level ? -policy.margin : policy.margin)
        if (distance <= threshold * scale) break
        level++
    }
    return level
}

/** 兵士は距離と画面上の背丈の両方で通常モデル・影の有無を決める。 */
export const UNIT_LOD = { enter: 850, exit: 950, enterPixels: 6, exitPixels: 4 } as const

/** 草は地表付近に限られる。俯瞰して穂先が数画素になる範囲で少しずつ間引く。 */
export function grassDensity(height: number, scale: number, density: number) {
    return density * Math.max(0, Math.min(1, (1400 - height / scale) / 700))
}
