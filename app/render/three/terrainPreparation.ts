import { createTerrainLayout, type TerrainLayout } from './terrainLayout'

/** 暗転中に一度だけ準備する。初回描画に間に合わなければ同期生成し、遅い返信を待たない。 */
export function createTerrainPreparation(size: number) {
    let layout: TerrainLayout | undefined
    let worker: Worker | undefined
    let source: 'worker' | 'sync' | undefined
    const stop = () => {
        worker?.terminate()
        worker = undefined
    }
    return {
        start() {
            if (layout || worker || typeof Worker === 'undefined') return
            try {
                const current = new Worker(new URL('./terrainLayout.worker.ts', import.meta.url), { type: 'module' })
                worker = current
                current.onmessage = ({ data }: MessageEvent<TerrainLayout>) => {
                    if (worker !== current) return
                    if (data.size === size) {
                        layout = data
                        source = 'worker'
                    }
                    stop()
                }
                current.onerror = current.onmessageerror = () => { if (worker === current) stop() }
                current.postMessage(size)
            } catch {
                stop()
            }
        },
        get source() { return source },
        take() {
            if (!layout) {
                stop()
                layout = createTerrainLayout(size)
                source = 'sync'
            }
            return layout
        },
        destroy() {
            stop()
            layout = undefined
            source = undefined
        },
    }
}
