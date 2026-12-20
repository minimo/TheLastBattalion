import type { WebGLRenderer } from 'three'

export function distribution(values: number[]) {
    if (!values.length) return null
    const sorted = [...values].sort((a, b) => a - b)
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]!
    return { count: sorted.length, median: percentile(.5), p95: percentile(.95) }
}

/** 開発時の明示的な計測のみ。GPU の結果は後続フレームで読み、同期を待たない。 */
export function createRenderProfile(renderer: WebGLRenderer) {
    const gl = renderer.getContext() as WebGL2RenderingContext
    const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2')
    const pending: WebGLQuery[] = []
    let active: WebGLQuery | null = null
    let last = 0, recording = false
    const samples = () => ({
        frameMs: [] as number[], cpuMs: [] as number[], simulationMs: [] as number[],
        labelsMs: [] as number[], armyMs: [] as number[],
        submitMs: [] as number[], gpuMs: [] as number[], drawCalls: [] as number[], triangles: [] as number[],
    })
    let data = samples()
    const discard = () => {
        for (const query of pending) gl.deleteQuery(query)
        pending.length = 0
    }
    const read = () => {
        if (!timer || !pending.length) return
        if (gl.getParameter(timer.GPU_DISJOINT_EXT)) { discard(); return }
        while (pending.length && gl.getQueryParameter(pending[0]!, gl.QUERY_RESULT_AVAILABLE)) {
            const query = pending.shift()!
            data.gpuMs.push(gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6)
            gl.deleteQuery(query)
        }
    }
    const api = {
        start() {
            discard()
            data = samples()
            last = 0
            recording = true
        },
        stop() {
            recording = false
            read()
            discard()
            const elapsed = data.frameMs.reduce((sum, ms) => sum + ms, 0)
            return {
                fps: elapsed ? 1000 * data.frameMs.length / elapsed : null,
                ...Object.fromEntries(Object.entries(data).map(([key, values]) => [key, distribution(values)])),
                gpuTimerSupported: !!timer,
                heapBytes: (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
                ...renderer.info.memory, programs: renderer.info.programs?.length,
                width: gl.drawingBufferWidth, height: gl.drawingBufferHeight,
            }
        },
    }
    return {
        api,
        begin(now: number) {
            if (!recording) return
            if (last) data.frameMs.push(now - last)
            last = now
            read()
            if (timer && data.frameMs.length % 4 === 0 && pending.length < 8) {
                active = gl.createQuery()
                if (active) gl.beginQuery(timer.TIME_ELAPSED_EXT, active)
            }
        },
        end(timings: { frameCpuMs: number; simulationMs: number; labelsMs: number; armyMs: number; renderSubmitMs: number }) {
            if (!recording) return
            if (active) {
                gl.endQuery(timer.TIME_ELAPSED_EXT)
                pending.push(active)
                active = null
            }
            data.cpuMs.push(timings.frameCpuMs)
            data.simulationMs.push(timings.simulationMs)
            data.labelsMs.push(timings.labelsMs)
            data.armyMs.push(timings.armyMs)
            data.submitMs.push(timings.renderSubmitMs)
            data.drawCalls.push(renderer.info.render.calls)
            data.triangles.push(renderer.info.render.triangles)
            if (data.cpuMs.length >= 3600) recording = false
        },
        destroy: discard,
    }
}
