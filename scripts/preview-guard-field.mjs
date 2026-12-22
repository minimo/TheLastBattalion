// Inspect the five production draw ranges at the same size and in the same pose.
// Playwright only. No dev server, saved game or substituted comparison mesh.
import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)('playwright')
const output = process.env.SCREENSHOTS ?? '/tmp/guard-lod'
await mkdir(output, { recursive: true })
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            import * as THREE from 'three'
            import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
            import { createTroopRenderer } from './app/render/three/troopRenderer'
            import { createArmyVisibility } from './app/render/three/armyVisibility'
            import { loadGuard } from './app/render/three/guardModel'
            window.studio={THREE,RoomEnvironment,createTroopRenderer,createArmyVisibility,loadGuard}
        `,
    },
    bundle: true,
    write: false,
    format: 'iife',
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1080 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
    })
    await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === '/')
            return route.fulfill({
                contentType: 'text/html',
                body: '<style>body{margin:0;background:#242930;color:white;font:16px system-ui}header{display:flex;align-items:center;height:60px}span{width:20%;text-align:center}canvas{display:block}</style><header></header>',
            })
        if (/^\/assets\/units\/guard\/(guard.bin|Albedo.png|Normal.png|ORM.png)$/.test(path))
            return route.fulfill({
                body: await readFile('public' + path),
                contentType: path.endsWith('.png') ? 'image/png' : 'application/octet-stream',
            })
        return route.abort()
    })
    await page.goto('http://localhost:8100/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const results = await page.evaluate(async () => {
        const { THREE: T, RoomEnvironment, createTroopRenderer, createArmyVisibility, loadGuard } = window.studio
        const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
        renderer.setSize(innerWidth, 1020)
        document.body.append(renderer.domElement)
        const scene = new T.Scene()
        scene.background = new T.Color(0xb5b6ac)
        const env = new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04)
        scene.environment = env.texture
        scene.environmentIntensity = 0.45
        const light = new T.DirectionalLight(0xffe4c9, 3)
        light.position.set(-2, 5, 3)
        light.castShadow = true
        scene.add(light, new T.HemisphereLight(0xc8e5e4, 0x56634d, 2.2))
        const camera = new T.OrthographicCamera(-18, 18, 12.24, -12.24, 0.01, 120)
        camera.position.set(0, 10, 52)
        camera.lookAt(0, 0, 0)
        const selector = new T.PerspectiveCamera(42, 16 / 9, 1, 4000)
        const view = { camera: selector, viewportHeight: 720, light, guardDetail: true }
        const visibility = createArmyVisibility(),
            group = new T.Group()
        scene.add(group)
        let loading
        const units = createTroopRenderer(group, (core) => (loading = loadGuard(core)))
        const soldiers = Array.from({ length: 5 }, (_, i) => ({
            id: 1,
            owner: 'player',
            type: 'infantry',
            hp: 100,
            swing: 0,
            moving: false,
            state: 'hold',
            x: 0,
            y: 0,
            heading: 0,
            gait: 0,
        }))
        function draw() {
            selector.position.set(0, 3.5, 30)
            visibility.prepare(
                soldiers,
                () => 0,
                1,
                () => 10,
                view,
            )
            units.select(soldiers, visibility, view)
            soldiers.forEach((s) => units.write(s, 0, 1, () => 0, visibility, true))
            units.finish()
        }
        draw()
        await loading
        const records = []
        for (const [row, heading] of [0, -1.23, Math.PI].entries()) {
            const rowGroup = new T.Group()
            scene.add(rowGroup)
            const ranges = []
            soldiers.forEach((s, i) => {
                s.heading = heading
                s.y = 30 - [30, 46, 88, 195, 610][i]
            })
            draw()
            for (const child of group.children.filter((m) => m.visible)) {
                const geo = child.geometry
                const root = geo.attributes.guardRoot
                const index = soldiers.findIndex((s) => s.y === root.getZ(0))
                const mesh = new T.Mesh(geo.clone(), child.material)
                mesh.frustumCulled = false
                mesh.position.set((index - 2) * 7.2, (1 - row) * 8.12 - 3.5, -root.getZ(0))
                rowGroup.add(mesh)
                ranges[index] = [geo.name, geo.drawRange.count / 3, geo.attributes.guardRoot.getW(0)]
            }
            records.push(ranges)
        }
        group.visible = false
        records[0].forEach(([, tri], i) => {
            const span = document.createElement('span')
            span.textContent = 'LOD ' + i + '     /     ' + tri + ' tris'
            document.querySelector('header').append(span)
        })
        renderer.render(scene, camera)
        return records
    })
    for (const row of results) {
        assert.equal(row.length, 5)
        assert.equal(new Set(row.map((o) => o[0])).size, 5)
        assert.equal(new Set(row.map((o) => o[2])).size, 1)
    }
    assert.deepEqual(errors, [])
    await page.screenshot({ path: output + '/guard-lods.png' })
    console.log(results[0])
} finally {
    await browser.close()
}
