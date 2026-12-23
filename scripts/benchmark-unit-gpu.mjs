// Compare both army renderers in one WebGL context, reversing draw order
// every frame. The baseline needs its app/, public/ and installed dependencies.
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

if (!process.argv[2]) throw Error('Usage: node scripts/benchmark-unit-gpu.mjs <baseline-directory>')
const roots = [path.resolve(process.argv[2]), process.cwd()]
const imports = roots.map((root, i) => {
    const src = (file) => JSON.stringify(path.join(root, 'app/render/three', file))
    return `import {createArmyRenderer as army${i}} from ${src('army')}
            import {guardModel as guard${i}} from ${src('guardModel')}`
})
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `import * as T from 'three'
            ${imports.join('\n')}
            window.studio = {T, variants:[[army0,guard0],[army1,guard1]]}`,
    },
    bundle: true,
    write: false,
})
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
    })
    await page.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.pathname === '/') return route.fulfill({ body: '<body></body>', contentType: 'text/html' })
        if (
            !/^\/assets\/units\/(unit-(albedo|mask)\.png|guard\/(guard.bin|Albedo.png|Normal.png|ORM.png))$/.test(
                url.pathname,
            )
        )
            return route.abort()
        const root = roots[Number(url.searchParams.get('version') ?? 1)]
        await route.fulfill({
            body: await readFile(root + '/public' + url.pathname),
            contentType: url.pathname.endsWith('.png') ? 'image/png' : 'application/octet-stream',
        })
    })
    await page.goto('http://localhost:8100/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const results = await page.evaluate(async () => {
        const { T, variants } = window.studio
        const renderer = new T.WebGLRenderer()
        renderer.setSize(1600, 900)
        document.body.append(renderer.domElement)
        const gl = renderer.getContext()
        const timer = gl.getExtension('EXT_disjoint_timer_query_webgl2')
        if (!timer) throw Error('GPU timer unavailable')
        const camera = new T.PerspectiveCamera(50, 16 / 9, 1, 5000)
        const scenes = variants.map(() => new T.Scene())
        const loads = []
        const armies = variants.map(([create, guard], i) => {
            const scene = scenes[i]
            scene.add(new T.HemisphereLight(0xffffff, 0x605340, 2), new T.DirectionalLight(0xffffff, 3))
            const file = (name) => '/assets/units/guard/' + name + '?version=' + i
            const loader = new T.TextureLoader()
            return create(
                scene,
                (core) =>
                    (loads[i] = Promise.all([
                        fetch(file('guard.bin')).then((r) => r.arrayBuffer()),
                        ...['Albedo', 'Normal', 'ORM'].map((name) => loader.loadAsync(file(name + '.png'))),
                    ]).then((args) => guard(...args, core))),
            )
        })
        const empty = new Set()
        const view = { camera, light: new T.DirectionalLight(), viewportHeight: 900, guardDetail: true }
        const frame = () => new Promise(requestAnimationFrame)
        const batches = []
        for (const [label, y, z] of [
            ['close', 20, 38],
            ['wide', 110, 126],
            ['all', 920, 150],
        ]) {
            camera.position.set(0, y, z)
            camera.lookAt(0, 3, 0)
            camera.updateMatrixWorld()
            const soldiers = Array.from({ length: 10000 }, (_, i) => {
                const row = Math.floor(i / 100),
                    col = i % 100
                return {
                    id: 100000 + i,
                    owner: row % 2 ? 'cpu' : 'player',
                    type: ['infantry', 'pikeman', 'archer', 'engineer', 'supply', 'cavalry', 'scout'][(row + col) % 7],
                    x: (col - 49.5) * 4.5,
                    y: (row - 49.5) * 5.5,
                    hp: 100,
                    heading: row % 2 ? Math.PI : 0,
                    state: 'fight',
                    squadId: 1,
                    moving: false,
                    vx: 0,
                    vy: 0,
                    gait: 0,
                    aim: 0,
                    arrows: 4,
                    attackTimer: 1,
                    swing: 0,
                }
            })
            const pending = []
            const samples = [[], []]
            const stats = []
            function collect() {
                if (gl.getParameter(timer.GPU_DISJOINT_EXT)) throw Error('Disjoint GPU samples')
                while (pending.length && gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)) {
                    const { q, i } = pending.shift()
                    samples[i].push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6)
                    gl.deleteQuery(q)
                }
            }
            for (let f = 0; f < 144; f++) {
                await frame()
                collect()
                for (const s of soldiers) s.swing = Math.max(0, 27 - ((f + s.id * 17) % 54)) / 60
                for (const i of f % 2 ? [1, 0] : [0, 1]) {
                    const army = armies[i]
                    army.update(soldiers, [], [], () => 0, f / 60, f / 60, empty, empty, empty, view)
                    const q = f >= 24 ? gl.createQuery() : null
                    if (q) gl.beginQuery(timer.TIME_ELAPSED_EXT, q)
                    renderer.render(scenes[i], camera)
                    if (q) {
                        gl.endQuery(timer.TIME_ELAPSED_EXT)
                        pending.push({ q, i })
                        stats[i] = {
                            lods: army.stats.unitLods.slice(),
                            calls: renderer.info.render.calls,
                            triangles: renderer.info.render.triangles,
                        }
                    }
                }
                if (f === 0) await Promise.all(loads)
            }
            for (let n = 0; n < 60 && pending.length; n++) {
                await frame()
                collect()
            }
            if (pending.length || gl.getError()) throw Error('GPU query error')
            const result = samples.map((list, i) => {
                list.sort((a, b) => a - b)
                return { ...stats[i], count: list.length, median: list[60], p95: list[113] }
            })
            batches.push({ label, before: result[0], after: result[1] })
        }
        for (const army of armies) army.destroy()
        renderer.dispose()
        return batches
    })
    assert.deepEqual(errors, [])
    for (const row of results) {
        assert.deepEqual(row.before.lods, row.after.lods)
        assert.equal(row.before.calls, row.after.calls)
        assert.ok(row.before.calls > 0 && row.before.count === 120 && row.after.count === 120)
        if (row.label === 'close') assert.ok(row.before.lods[0] > 0)
        if (row.label === 'all') assert.equal(row.before.lods[4], 10000)
        console.log(JSON.stringify(row))
    }
} finally {
    await browser.close()
}
