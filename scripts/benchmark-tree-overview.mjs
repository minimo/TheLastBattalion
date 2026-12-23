// Run against the local development server. Compare both paths in a single WebGL context.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (m.type() === 'error' && /shader|webgl/i.test(m.text())) errors.push(m.text())
    })
    await page.addInitScript(() => {
        window.__THREE_DEVTOOLS__ = new EventTarget()
        window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
            if (detail.isWebGLRenderer) window.renderer = detail
        })
    })
    await page.goto('http://localhost:8100/')
    await page.waitForFunction(() => window.__tlbTreeOverview && window.renderer && window.__tlbStore, null, {
        timeout: 60000,
    })
    for (const map of ['standard', 'forest']) {
        const result = await page.evaluate(
            async ({ map, count }) => {
                const store = window.__tlbStore
                store.startGame('1', 'field', map, false, 'noon', 'clear')
                store.update = () => {}
                store.revealEnemies = true
                const wait = async (n) => {
                    for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame)
                }
                await wait(60)
                const renderer = window.renderer
                const compare = () =>
                    new Promise((resolve, reject) => {
                        const render = renderer.render
                        renderer.render = function (scene, camera) {
                            renderer.render = render
                            const gl = this.getContext()
                            const w = gl.drawingBufferWidth,
                                h = gl.drawingBufferHeight
                            const sun = scene.children.find((o) => o.isDirectionalLight && o.castShadow)
                            const capture = (merge) => {
                                window.__tlbTreeOverview(merge)
                                sun.shadow.needsUpdate = true
                                render.call(this, scene, camera)
                                const pixels = new Uint8Array(w * h * 4)
                                gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
                                if (gl.getError() !== gl.NO_ERROR) throw Error('Readback failed')
                                return pixels
                            }
                            try {
                                const a = capture(false),
                                    b = capture(true)
                                let changed = 0,
                                    max = 0,
                                    sum = 0
                                for (let i = 0; i < a.length; i += 4) {
                                    let delta = 0
                                    for (let j = i; j < i + 3; j++) delta = Math.max(delta, Math.abs(a[j] - b[j]))
                                    if (delta) changed++
                                    sum += delta
                                    max = Math.max(delta, max)
                                }
                                resolve({ w, h, changed, max, mean: sum / (w * h) })
                            } catch (e) {
                                reject(e)
                            }
                        }
                    })
                const initial = window.__tlbRenderStats()
                const pixels = await compare()
                store.revealEnemies = false
                await wait(30)
                const fogPixels = await compare()
                store.revealEnemies = true
                await wait(30)
                const samples = []
                for (const merge of [false, true, true, false, true, false, false, true]) {
                    const start = performance.now()
                    window.__tlbTreeOverview(merge)
                    const prepare = performance.now() - start
                    await wait(6)
                    window.__tlbProfile.start()
                    await wait(count)
                    const { fps, cpuMs, frameMs, gpuMs, gpuMeanMs, triangles, drawCalls } = window.__tlbProfile.stop()
                    samples.push({ merge, prepare, fps, cpuMs, frameMs, gpuMs, gpuMeanMs, triangles, drawCalls })
                }
                return { map, initial, pixels, fogPixels, samples }
            },
            { map, count: Number(process.env.FRAMES ?? 120) },
        )
        console.log(JSON.stringify(result))
        assert.deepEqual(errors, [])
        for (const image of [result.pixels, result.fogPixels])
            assert.ok(image.changed < image.w * image.h * 0.001, 'Overview image changed')
        assert.ok(
            result.samples.filter((s) => s.merge).every((s) => s.drawCalls.median < result.samples[0].drawCalls.median / 2),
            'Missing batches',
        )
    }
} finally {
    await browser.close()
}
