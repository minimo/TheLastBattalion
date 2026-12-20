export const QUALITY_LEVELS = ['low', 'standard', 'high'] as const
export type Quality = typeof QUALITY_LEVELS[number]
export const DEFAULT_QUALITY: Quality = 'standard'

/** 画質で変えてよいのは描画だけ。視界、地形の高さ、通行判定などの計算には使わない。 */
export const QUALITY = {
    low:      { label: '軽量',   pixelRatio: 1,    shadowSize: 1024, detail: .65, grass: .4, unitDistance: .7 },
    standard: { label: '標準',   pixelRatio: 1.25, shadowSize: 2048, detail: 1,   grass: .8, unitDistance: 1 },
    high:     { label: '高画質', pixelRatio: 1.75, shadowSize: 4096, detail: 1.1, grass: 1,  unitDistance: 1.1 },
} as const

export function parseQuality(value: string | null): Quality {
    return QUALITY_LEVELS.find(key => key === value) ?? DEFAULT_QUALITY
}

export function pixelRatio(quality: Quality, deviceRatio: number) {
    return Math.min(deviceRatio || 1, QUALITY[quality].pixelRatio)
}

/** 画面上の大きさの目安。縦720 CSS px・画角42度を基準に、極端な距離の変化は抑える。 */
const REFERENCE_FOCAL_LENGTH = 720 / Math.tan(21 * Math.PI / 180)
export function detailScale(quality: Quality, height: number, projectionY: number) {
    const ratio = height * projectionY / REFERENCE_FOCAL_LENGTH
    return QUALITY[quality].detail * Math.max(.75, Math.min(1, ratio))
}
