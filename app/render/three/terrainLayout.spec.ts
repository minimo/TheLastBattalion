import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTerrainLayout, terrainIndices } from './terrainLayout'
import { createTerrainPreparation } from './terrainPreparation'

afterEach(() => vi.unstubAllGlobals())

describe('地形の三角形の先読み', () => {
    it('区画をまたいで従来の三角形と順序を維持し、大きな索引は32ビットにする', () => {
        const size = 259
        const layout = createTerrainLayout(size)
        const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i)
        for (const chunk of layout.chunks) {
            const xs = range(chunk.startX, chunk.endX), ys = range(chunk.startY, chunk.endY)
            const expected = terrainIndices(xs, ys, size)
            expect(chunk.fine.length).toBe(expected.length)
            expect(chunk.fine.every((n, i) => n === expected[i])).toBe(true)
        }
        expect(layout.chunks[0]!.fine).toBeInstanceOf(Uint16Array)
        expect(layout.chunks.at(-1)!.fine).toBeInstanceOf(Uint32Array)
    })

    it.each(['ready', 'late', 'failed'])('Workerが%sでも一度だけ受け取り、再戦で共有する', state => {
        const terminate = vi.fn()
        let reply: (data: ReturnType<typeof createTerrainLayout>) => void
        vi.stubGlobal('Worker', class {
            terminate = terminate
            onmessage!: (event: { data: ReturnType<typeof createTerrainLayout> }) => void
            onerror!: () => void
            postMessage() {
                reply = data => this.onmessage({ data })
                if (state === 'failed') this.onerror()
            }
        })
        const preparation = createTerrainPreparation(9)
        const layout = createTerrainLayout(9)
        preparation.start()
        if (state === 'ready') reply!(layout)
        const first = preparation.take()
        expect(first).toEqual(layout)
        expect(first === layout).toBe(state === 'ready')
        if (state === 'late') reply!(layout)
        expect(preparation.take()).toBe(first)
        preparation.destroy()
        expect(terminate).toHaveBeenCalledTimes(1)
    })
})
