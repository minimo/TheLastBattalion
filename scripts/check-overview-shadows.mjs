// Compare a reused shadow map to a fresh one without advancing the scene.
// Readback is synchronous and must run after the benchmark has stopped.
export function checkOverviewShadows(page) {
    return page.evaluate(
        () =>
            new Promise((resolve, reject) => {
                const renderer = window.gameRenderer
                const render = renderer.render
                let remaining = 120
                renderer.render = function (scene, camera) {
                    const light = scene.children.find((o) => o.isDirectionalLight && o.castShadow)
                    if (!light || light.shadow.autoUpdate || light.shadow.needsUpdate) {
                        if (!--remaining) {
                            renderer.render = render
                            reject(Error('No reusable shadow frame'))
                        }
                        return render.call(this, scene, camera)
                    }
                    renderer.render = render
                    const gl = this.getContext()
                    const width = gl.drawingBufferWidth,
                        height = gl.drawingBufferHeight
                    function capture() {
                        render.call(renderer, scene, camera)
                        const data = new Uint8Array(width * height * 4)
                        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data)
                        if (gl.getError() !== gl.NO_ERROR) throw Error('Unable to read the overview frame')
                        return data
                    }
                    try {
                        const reused = capture()
                        light.shadow.needsUpdate = true
                        const fresh = capture()
                        if (light.shadow.needsUpdate) throw Error('Shadow map was not refreshed')
                        let changed = 0,
                            maxDelta = 0,
                            sum = 0
                        for (let i = 0; i < fresh.length; i += 4) {
                            let delta = 0
                            for (let c = i; c < i + 3; c++) delta = Math.max(delta, Math.abs(fresh[c] - reused[c]))
                            if (delta) changed++
                            maxDelta = Math.max(maxDelta, delta)
                            sum += delta
                        }
                        resolve({ width, height, changed, maxDelta, meanDelta: sum / (width * height) })
                    } catch (error) {
                        reject(error)
                    }
                }
            }),
    )
}
