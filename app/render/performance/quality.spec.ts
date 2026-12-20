import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPinia } from 'pinia'
import { useGraphicsStore } from '../../stores/graphics'
import { detailScale, parseQuality, pixelRatio } from './quality'
import { detailLevel, LOD } from './lod'

afterEach(() => vi.unstubAllGlobals())

describe('画質設定', () => {
    it('未設定・不正な値は標準にし、次回起動時に選択を復元する', () => {
        expect(parseQuality(null)).toBe('standard')
        expect(parseQuality('unsupported')).toBe('standard')
        const data = new Map<string, string>()
        vi.stubGlobal('localStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data) })
        useGraphicsStore(createPinia()).select('low')
        expect(useGraphicsStore(createPinia()).quality).toBe('low')
    })

    it('保存先が使えなくても切り替えられる', () => {
        const denied = () => { throw new Error('Storage unavailable') }
        vi.stubGlobal('localStorage', { getItem: denied, setItem: denied })
        const store = useGraphicsStore(createPinia())
        expect(store.quality).toBe('standard')
        store.select('high')
        expect(store.quality).toBe('high')
    })

    it('端末の解像度と画質ごとの上限を超えない', () => {
        expect(pixelRatio('high', 1)).toBe(1)
        expect(pixelRatio('low', 2)).toBe(1)
        expect(pixelRatio('standard', 2)).toBe(1.25)
        expect(pixelRatio('high', 2)).toBe(1.75)
    })

    it('画面の高さと画角で詳細表示の距離を調整する', () => {
        const projection = 1 / Math.tan(21 * Math.PI / 180)
        expect(detailScale('standard', 720, projection)).toBeCloseTo(1)
        expect(detailScale('standard', 360, projection)).toBe(.75)
        expect(detailScale('standard', 720, projection * .9)).toBeCloseTo(.9)
        expect(detailScale('low', 1080, projection)).toBeLessThan(1)
    })

    it('境界付近では前の段階を維持し、大移動時は一度で切り替える', () => {
        expect(detailLevel(LOD.bridge, 490, 0, 1)).toBe(0)
        expect(detailLevel(LOD.bridge, 490, 1, 1)).toBe(1)
        expect(detailLevel(LOD.bridge, 490, 0, .65)).toBe(1)
        expect(detailLevel(LOD.woodland, 2000, 0, 1)).toBe(3)
        expect(detailLevel(LOD.woodland, 100, 3, 1)).toBe(0)
    })
})
