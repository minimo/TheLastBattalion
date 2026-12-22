// Re-render the same frame with all shadow-only bodies restored.
// Comparing separate animation frames would also pick up wind and foliage.
export function checkMeleeCoverage(page) {
    return page.evaluate(
        () =>
            new Promise((resolve, reject) => {
                const renderer = window.gameRenderer
                const render = renderer.render,
                    draw = renderer.renderBufferDirect
                renderer.render = function (scene, camera) {
                    if (!scene.getObjectByName('army')) return render.call(this, scene, camera)
                    renderer.render = render
                    const counts = new Map()
                    let full = false,
                        restored = 0
                    renderer.renderBufferDirect = function (cam, pass, geometry, material, object, group) {
                        const saved = geometry.instanceCount
                        if (geometry.hasAttribute('guardRoot')) {
                            if (!pass) counts.set(object, saved)
                            else if (full && counts.has(object)) {
                                geometry.instanceCount = counts.get(object)
                                restored += geometry.instanceCount - saved
                            }
                        }
                        try {
                            return draw.call(this, cam, pass, geometry, material, object, group)
                        } finally {
                            if (geometry.isInstancedBufferGeometry) geometry.instanceCount = saved
                        }
                    }
                    try {
                        const gl = renderer.getContext(),
                            w = gl.drawingBufferWidth,
                            h = gl.drawingBufferHeight
                        function capture() {
                            render.call(renderer, scene, camera)
                            const data = new Uint8Array(w * h * 4)
                            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data)
                            if (gl.getError() !== gl.NO_ERROR) throw new Error('Unable to read the melee frame')
                            return new Uint32Array(data.buffer)
                        }
                        const normal = capture()
                        full = true
                        if (!normal.some((pixel) => pixel !== normal[0])) throw new Error('Empty melee frame')
                        const reference = capture()
                        let different = 0
                        for (let i = 0; i < normal.length; i++) if (normal[i] !== reference[i]) different++
                        resolve({ restored, different, width: w, height: h })
                    } catch (e) {
                        reject(e)
                    } finally {
                        renderer.renderBufferDirect = draw
                    }
                }
            }),
    )
}
