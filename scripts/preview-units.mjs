// Inspect the five production draw ranges at the same size and in the same pose.
// Playwright only. No dev server, saved game or substituted comparison mesh.
import { createRequire } from 'node:module'
import { mkdir, readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)('playwright')
const output = process.env.SCREENSHOTS ?? '/tmp/tlb-units'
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
            import {strideLength} from './app/render/three/troopGait'
            import {rigs,types} from './app/render/three/troopRig'
            window.studio={rigs,types,strideLength,THREE,RoomEnvironment,createTroopRenderer,createArmyVisibility,loadGuard}
        `,
    },
    bundle: true,
    write: false,
    format: 'iife',
})
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 2240, height: 1020 }, deviceScaleFactor: 1 })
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
                body: '<style>body{margin:0;background:#242930;color:white;font:16px system-ui}header{display:flex;align-items:center;height:60px}span{flex:1;text-align:center}canvas{display:block}</style><header></header>',
            })
        if (path === '/assets/units/unit-albedo.png')
            return route.fulfill({ body: await readFile('public' + path), contentType: 'image/png' })
        if (/^\/assets\/units\/guard\/(guard.bin|Albedo.png|Normal.png|ORM.png)$/.test(path))
            return route.fulfill({
                body: await readFile('public' + path),
                contentType: path.endsWith('.png') ? 'image/png' : 'application/octet-stream',
            })
        return route.abort()
    })
    await page.goto('http://localhost:8100/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate(async () => {
        const { THREE: T, RoomEnvironment, createTroopRenderer, createArmyVisibility, loadGuard } = window.studio
        const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
        renderer.setSize(innerWidth, innerHeight - 60)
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
        const { rigs, types, strideLength } = window.studio
        const group = new T.Group()
        const selector = new T.PerspectiveCamera(42, 1, 1, 5000)
        const view = { camera: selector, light, viewportHeight: 720, guardDetail: true }
        const visibility = createArmyVisibility()
        let load
        const atlas = new T.MeshStandardMaterial({ map: new T.Texture() })
        const army = createTroopRenderer(group, (core) => (load = loadGuard(core)), atlas)
        atlas.map = await new T.TextureLoader().loadAsync('/assets/units/unit-albedo.png')
        atlas.map.colorSpace = T.SRGBColorSpace
        const gallery = new T.Group()
        scene.add(gallery)
        const flat = () => 0
        function draw(owner, type, level, heading, mode = 'idle', frame = 0, id = 1) {
            const rig = rigs[owner][type]
            const s = {
                id,
                type,
                owner,
                x: 0,
                y: 0,
                state: 'hold',
                swing: 0,
                aim: 0,
                heading,
                hp: 100,
                arrows: 10,
                gait: 0,
                vx: 0,
                vy: 0,
            }
            if (mode === 'attack') {
                Object.assign(s, { state: 'fight', aim: 0.19, attackTimer: frame < 0 ? -frame : 1, swing: Math.max(0, frame) })
            }
            if (mode === 'march' || mode === 'run') {
                const run = mode === 'run'
                Object.assign(s, { moving: true, vy: run ? 18 : 7, gait: frame * strideLength(rig.rider, run, rig.scale) })
            }
            selector.position.set(0, rig.height / 2, ([28, 46, 88, 196, 610][level] * rig.height) / 7)
            visibility.prepare([s], flat, 0, () => rig.radius, view)
            army.select([s], visibility, view)
            const actual = army.write(s, 0, 0, flat, visibility, true)
            army.finish()
            if (actual !== level && rig.id >= 0) throw Error(rig.name + ' wrong LOD ' + actual)
            const source = group.children.find((m) => m.visible)
            const mesh = new T.Mesh(source.geometry.clone(), source.material)
            mesh.frustumCulled = false
            gallery.add(mesh)
            return mesh
        }
        draw('player', 'infantry', 0, 0)
        await load
        window.renderLineup = ({ angle, level, owner, mode }) => {
            for (const mesh of gallery.children) mesh.geometry.dispose()
            gallery.clear()
            const labels = owner && !mode ? [0, 1, 2, 3, 4].map((n) => 'LOD ' + n) : types.map((t) => t.toUpperCase())
            document.querySelector('header').innerHTML = labels.map((l) => '<span>' + l + '</span>').join('')
            if (mode === 'variation' || mode === 'variation-lods') {
                const compare = mode === 'variation-lods'
                const ids = [1, 4, 10, 15, 16]
                const labels = ids.map((id, i) => (compare ? 'LOD ' + i + ' · ID 15' : 'ID ' + id))
                document.querySelector('header').innerHTML = labels.map((l) => '<span>' + l + '</span>').join('')
                const rows = [
                    ['cpu', 'scout'],
                    ['player', 'scout'],
                    ['cpu', 'infantry'],
                    ['player', 'infantry'],
                ]
                const width = innerWidth / ids.length,
                    height = (innerHeight - 60) / rows.length
                renderer.setSize(innerWidth, innerHeight - 60)
                renderer.setScissorTest(true)
                for (const [row, [side, type]] of rows.entries()) {
                    const rig = rigs[side][type]
                    const half = rig.height * 0.59
                    const camera = new T.OrthographicCamera(
                        (-half * width) / height,
                        (half * width) / height,
                        half,
                        -half,
                        0.1,
                        140,
                    )
                    camera.position.set(0, rig.height * 0.52, 80)
                    for (const [i, id] of ids.entries()) {
                        const mesh = draw(
                            side,
                            type,
                            compare ? i : 0,
                            rig.rider ? -0.92 : -0.38,
                            'march',
                            0.15,
                            compare ? 15 : id,
                        )
                        renderer.setViewport(i * width, row * height, width, height)
                        renderer.setScissor(i * width, row * height, width, height)
                        renderer.render(scene, camera)
                        gallery.remove(mesh)
                        mesh.geometry.dispose()
                    }
                }
                renderer.setScissorTest(false)
                return
            }
            if (mode === 'mounts' || mode === 'mount-lods') {
                const compare = mode === 'mount-lods'
                const views = compare
                    ? Array.from({ length: 5 }, (_, i) => 'LOD ' + i)
                    : ['PROFILE', 'THREE QUARTER', 'HEAD & BRIDLE']
                document.querySelector('header').innerHTML = views.map((l) => '<span>' + l + '</span>').join('')
                const width = innerWidth / views.length,
                    height = (innerHeight - 60) / 2
                renderer.setSize(innerWidth, 2 * height)
                renderer.setScissorTest(true)
                for (const [row, side] of ['cpu', 'player'].entries()) {
                    const rig = rigs[side].scout
                    const scale = rig.scale * 4
                    for (let i = 0; i < views.length; i++) {
                        const detail = !compare && i === 2
                        const heading = compare ? 1.32 : [1.57, -0.63, 0.65][i]
                        const half = (detail ? 59 : 134) * scale
                        const camera = new T.OrthographicCamera(
                            (-half * width) / height,
                            (half * width) / height,
                            half,
                            -half,
                            0.1,
                            140,
                        )
                        const mesh = draw(side, 'scout', compare ? i : 0, heading, compare ? 'march' : 'idle', 0.13)
                        camera.position.set(
                            detail ? Math.sin(heading) * (rig.wolf ? 108 : 95) * scale : 0,
                            (detail ? (rig.wolf ? 151 : 170) : 121) * scale,
                            80,
                        )
                        renderer.setViewport(i * width, row * height, width, height)
                        renderer.setScissor(i * width, row * height, width, height)
                        renderer.render(scene, camera)
                        gallery.remove(mesh)
                        mesh.geometry.dispose()
                    }
                }
                renderer.setScissorTest(false)
                return
            }
            if (mode === 'portrait') {
                const size = innerWidth / types.length
                renderer.setSize(innerWidth, size * 2)
                renderer.setScissorTest(true)
                const camera = new T.OrthographicCamera(-1.35, 1.35, 1.35, -1.35, 0.1, 140)
                for (const row of [0, 1]) {
                    types.forEach((type, i) => {
                        const rig = rigs[owner][type]
                        const mesh = draw(owner, type, 0, row ? -0.26 : 1.18)
                        const scale = owner === 'cpu' ? rig.scale * 100 : 1
                        camera.zoom = 1 / scale
                        camera.updateProjectionMatrix()
                        const center = owner === 'cpu' ? Math.sin(row ? -0.26 : 1.18) * 0.64 * scale : 0
                        camera.position.set(center, rig.height - 1.14 * scale, 80)
                        renderer.setViewport(i * size, row * size, size, size)
                        renderer.setScissor(i * size, row * size, size, size)
                        renderer.render(scene, camera)
                        gallery.remove(mesh)
                        mesh.geometry.dispose()
                    })
                }
                renderer.setScissorTest(false)
                return
            }
            const rows = owner ? (mode ? 4 : 7) : 2
            const width = labels.length * 13,
                height = rows * 13
            const camera = new T.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 140)
            camera.position.set(0, 0, 80)
            renderer.setSize(innerWidth, innerHeight - 60)
            for (let i = 0; i < rows; i++)
                labels.forEach((_, j) => {
                    const mesh = draw(
                        owner || ['player', 'cpu'][i],
                        types[owner && !mode ? i : j],
                        level ?? j,
                        angle,
                        mode,
                        mode === 'attack' ? (types[j] === 'archer' ? [0, 0.7, 0.35, 0.1] : [-0.12, 0.45, 0.315, 0.09])[i] : i / 4,
                    )
                    mesh.position.set((j - (labels.length - 1) * 0.5) * 13, height / 2 - 11.2 - 13 * i, 0)
                })
            renderer.render(scene, camera)
        }
    })
    const capture = async (name, config, w, h) => {
        await page.setViewportSize({ width: w, height: h + 60 })
        await page.evaluate((options) => window.renderLineup(options), config)
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
        await page.screenshot({ path: output + '/' + name + '.png' })
        assert.deepEqual(errors, [])
    }
    for (const mode of ['variation', 'variation-lods']) await capture(mode, { mode }, 2200, 1320)
    await capture('mount-lods', { mode: 'mount-lods' }, 2000, 620)
    await capture('mounts', { mode: 'mounts' }, 1980, 960)
    await capture('human-portraits', { mode: 'portrait', owner: 'player' }, 2240, 640)
    await capture('demon-portraits', { mode: 'portrait', owner: 'cpu' }, 2240, 640)
    for (const [name, angle, level] of [
        ['front', -0.42, 0],
        ['side', -1.36, 0],
        ['back', 2.72, 0],
        ['far', -0.42, 4],
    ])
        await capture(name, { angle, level }, 2240, 640)
    for (const owner of ['player', 'cpu']) {
        await capture('lod-' + owner, { angle: -0.51, owner }, 1300, 1820)
        for (const mode of ['attack', 'march', 'run'])
            await capture(mode + '-' + owner, { angle: -1.18, owner, level: 1, mode }, 1750, 1000)
    }
} finally {
    await browser.close()
}
