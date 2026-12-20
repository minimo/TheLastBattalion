import { defineStore } from 'pinia'
import { DEFAULT_QUALITY, parseQuality, type Quality } from '~/render/performance/quality'

const key = 'tlb.graphics.quality'

function load(): Quality {
    try { return parseQuality(localStorage.getItem(key)) } catch { return DEFAULT_QUALITY }
}

export const useGraphicsStore = defineStore('graphics', {
    state: () => ({ quality: load() }),
    actions: {
        select(quality: Quality) {
            this.quality = quality
            try { localStorage.setItem(key, quality) } catch { /* 保存不可でもこの場で反映する */ }
        },
    },
})
