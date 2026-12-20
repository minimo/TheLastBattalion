// Static U0–U2 review. Uses a private Playwright page and never replaces the live unit.
import { createRequire } from 'node:module'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { pathToFileURL } from 'node:url'

const output = process.env.SCREENSHOTS ?? '/tmp/tlb-guard'
await mkdir(output, { recursive: true })
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
        import * as THREE from 'three'
        import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
        import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
        import { createUnitAssetModel } from './app/render/three/unitAsset'
        import { FACTION } from './app/render/three/models'
        import previous from './app/render/three/assets/humanInfantry.json'
        const historicalGuard = () => createUnitAssetModel(previous, 'baseline', FACTION.player, 1.75)
        import { createUnitMaterial } from './app/render/three/unitMaterial'
        window.studio = { THREE, GLTFLoader, RoomEnvironment, historicalGuard, createUnitMaterial }
    `,
    },
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
})
function review(T, renderer, scene, row, old, guard) {
    const camera = new T.OrthographicCamera(-2, 2, 1, -1, 0.01, 30)
    const canvas = renderer.domElement
    let angle = 0,
        elevation = 0.09,
        zoom = 1,
        pair = true,
        drag
    const update = () => {
        const w = canvas.clientWidth,
            h = canvas.clientHeight
        const span = Math.max(2.22, ((pair ? 2.85 : 1.5) * h) / w) / zoom
        Object.assign(camera, { left: (-span * w) / h / 2, right: (span * w) / h / 2, top: span / 2, bottom: -span / 2 })
        const aim = 0.9 + 0.51 * (1 - 1 / zoom)
        camera.position.set(0, aim + 10 * Math.sin(elevation), 10 * Math.cos(elevation))
        camera.lookAt(0, aim, 0)
        camera.updateProjectionMatrix()
        old.rotation.y = guard.rotation.y = angle
        renderer.setSize(w, h, false)
        renderer.render(scene, camera)
    }
    function display() {
        row.clear()
        old.position.x = -0.66
        guard.position.x = pair ? 0.66 : 0
        if (pair) row.add(old)
        row.add(guard)
        document.getElementById('mode').textContent = pair ? '新版のみ' : '新旧を比較'
        document.querySelector('footer').classList.toggle('single', !pair)
        update()
    }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    canvas.onpointerdown = (e) => {
        canvas.setPointerCapture(e.pointerId)
        drag = { x: e.clientX, y: e.clientY, angle, elevation }
    }
    canvas.onpointermove = (e) => {
        if (!drag) return
        angle = drag.angle + (e.clientX - drag.x) * 0.012
        elevation = T.MathUtils.clamp(drag.elevation + (e.clientY - drag.y) * 0.006, 0, 1.38)
        update()
    }
    canvas.onlostpointercapture = () => {
        drag = undefined
    }
    canvas.onwheel = (e) => {
        e.preventDefault()
        zoom = T.MathUtils.clamp(zoom * Math.exp(-0.001 * e.deltaY), 0.85, 2.5)
        update()
    }
    document.getElementById('mode').onclick = () => {
        pair = !pair
        display()
    }
    for (const button of document.querySelectorAll('[data-view]')) {
        button.onclick = () => {
            angle = (Number(button.dataset.view) * Math.PI) / 2
            elevation = 0.09
            zoom = 1
            update()
        }
    }
    window.addEventListener('resize', update)
    window.stopResize = () => window.removeEventListener('resize', update)
    display()
}

async function createStudio(files) {
    const { THREE: T, GLTFLoader, RoomEnvironment, historicalGuard, createUnitMaterial } = window.studio
    T.DefaultLoadingManager.setURLModifier((url) => files[url] ?? url)
    const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    document.body.append(renderer.domElement)
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    const scene = new T.Scene()
    const pmrem = new T.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environmentIntensity = 0.52
    scene.background = new T.Color(0xb6b5ab)
    const sun = new T.DirectionalLight(0xffeed6, 2.6)
    sun.position.set(-4, 8, 5)
    sun.castShadow = true
    sun.shadow.mapSize.setScalar(2048)
    Object.assign(sun.shadow.camera, { left: -4, right: 4, bottom: -4, top: 4, near: 0.1, far: 24 })
    sun.shadow.normalBias = 0.002
    sun.shadow.bias = -0.00015
    sun.shadow.radius = 4
    const rim = new T.DirectionalLight(0xd1e4ff, 1.5)
    rim.position.set(2, 3, -4)
    scene.add(sun, rim, new T.HemisphereLight(0xe1eeff, 0xd1bc99, 1.3))
    const ground = new T.Mesh(new T.PlaneGeometry(500, 500), new T.ShadowMaterial({ opacity: 0.22 }))
    ground.rotation.x = -Math.PI / 2
    ground.receiveShadow = true
    scene.add(ground)
    const loaded = new Promise((resolve, reject) => {
        T.DefaultLoadingManager.onLoad = resolve
        T.DefaultLoadingManager.onError = reject
    })
    const { material } = createUnitMaterial()
    const old = new T.Group(),
        model = historicalGuard()
    old.scale.setScalar(model.scale / 4)
    for (const p of model.parts) {
        const mesh = new T.Mesh(p.geometry, material)
        mesh.position.copy(p.pivot)
        old.add(mesh)
    }
    const guard = (await new GLTFLoader().loadAsync('/guard.glb')).scene
    await loaded
    const mesh = guard.getObjectByProperty('isMesh', true)
    const g = mesh.geometry,
        m = mesh.material
    if (!m.map || !m.normalMap || !m.roughnessMap || !m.metalnessMap || !g.getAttribute('color'))
        throw Error('Missing guard surface')
    const box = new T.Box3().setFromObject(guard)
    if (Math.abs(box.min.y) > 0.001 || g.index.count > 6000 * 3) throw Error('Invalid sole or triangle count')
    for (const unit of [old, guard]) {
        unit.position.y = -new T.Box3().setFromObject(unit).min.y
        unit.traverse((obj) => {
            obj.castShadow = obj.receiveShadow = true
        })
    }
    const labels = document.querySelectorAll('footer span')
    const count = model.parts.reduce((sum, p) => sum + p.geometry.index.count / 3, 0)
    labels[0].textContent = '現行　' + count.toLocaleString('ja-JP') + ' 三角形'
    labels[1].textContent = '新版　' + (g.index.count / 3).toLocaleString('ja-JP') + ' 三角形'
    const row = new T.Group()
    scene.add(row)
    window.draw = (mode) => {
        row.clear()
        const close = mode === 'portrait'
        const [width, height, span] =
            mode === 'turnaround' ? [2048, 650, 6.98] : close ? [1000, 1100, 1.56] : [1800, 800, 4.85]
        const h = (span * height) / width
        const camera = new T.OrthographicCamera(-span / 2, span / 2, h / 2, -h / 2, 0.1, 30)
        camera.position.set(0, 1.96, 11)
        camera.lookAt(0, close ? 1.22 : 0.9, 0)
        const place = (object, x, angle) => {
            const unit = object.clone()
            unit.position.x = x
            unit.rotation.y = angle
            row.add(unit)
        }
        if (mode === 'portrait') place(guard, 0, 0.22)
        if (mode === 'compare') {
            place(old, -1.87, 0)
            place(guard, -0.76, 0)
            place(guard, 0.65, -Math.PI / 2)
            place(guard, 1.8, Math.PI)
        }
        if (mode === 'turnaround') {
            for (const [i, angle] of [0, -Math.PI / 2, Math.PI].entries()) {
                place(old, 2.3 * (i - 1) - 0.57, angle)
                place(guard, 2.3 * (i - 1) + 0.57, angle)
            }
        }
        if (mode === 'study') {
            for (const [i, angle] of [0, -0.7, 1.3, Math.PI].entries()) place(guard, (i - 1.5) * 1.18, angle)
            row.traverse((obj) => {
                if (obj.isMesh) obj.material = new T.MeshStandardMaterial({ color: 0x8c857d, roughness: 0.75 })
            })
        }
        renderer.setPixelRatio(1)
        renderer.setSize(width, height)
        renderer.render(scene, camera)
    }
    review(T, renderer, scene, row, old, guard)
    return {
        triangles: g.index.count / 3,
        vertices: g.attributes.position.count,
        min: box.min.toArray(),
        max: box.max.toArray(),
    }
}

const files = {}
for (const url of ['/guard.glb', '/assets/units/unit-albedo.png', '/assets/units/unit-mask.png']) {
    const model = url.endsWith('glb')
    const buffer = await readFile(model ? 'assets/blender/guard/guard.glb' : 'public' + url)
    files[url] = 'data:' + (model ? 'model/gltf-binary' : 'image/png') + ';base64,' + buffer.toString('base64')
}
const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>重装剣盾兵 ｜ The Last Battalion</title>
<style>
*{box-sizing:border-box}body{margin:0;height:100dvh;background:#212625;color:#f2e9d8;font:14px system-ui,sans-serif;display:grid;grid-template-rows:auto 1fr auto}
header,nav,footer{display:flex;align-items:center}header{justify-content:space-between;gap:10px;flex-wrap:wrap;padding:16px 4vw;border-bottom:2px solid #bd9958}
h1{font:600 20px serif;letter-spacing:2px;margin:0}small{display:block;font:10px system-ui;letter-spacing:3px;color:#d5b275;margin-bottom:4px}
nav{gap:6px}button{background:#313737;border:1px solid #626964;color:inherit;border-radius:4px;padding:8px 14px;cursor:pointer}button:hover,button:focus-visible{border-color:#f4c980}#mode{background:#d9bb85;color:#232522}
canvas{grid-row:2;display:block;min-height:0;width:100%;height:100%;cursor:grab;touch-action:none}canvas:active{cursor:grabbing}
footer{grid-row:3;justify-content:space-around;padding:14px 0 10px;flex-wrap:wrap}footer.single span:first-child{display:none}p{width:100%;text-align:center;color:#b0bbb9;font-size:12px;margin:9px 0 0}
@media(max-width:650px){button{padding:6px 10px}footer{font-size:12px}header{padding:10px 4vw}}
</style>
<header><h1><small>THE LAST BATTALION</small>人間軍　重装剣盾兵</h1><nav>
<button data-view="0">正面</button><button data-view="-1">側面</button><button data-view="2">背面</button><button id="mode">新版のみ</button>
</nav></header>
<footer><span>現行</span><span>新版</span><p>ドラッグで回転　ホイールで拡大・縮小</p></footer>
<script>
${bundle.outputFiles[0].text}
${review}
${createStudio}
window.ready = createStudio(${JSON.stringify(files)})
</script></html>`
await writeFile(output + '/guard-review.html', html)
if (process.argv.includes('--html')) process.exit(0)
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto(pathToFileURL(output + '/guard-review.html').href)
    console.log(await page.evaluate(() => window.ready))
    await page.screenshot({ path: output + '/review.png' })
    await page.mouse.move(700, 400)
    await page.mouse.down()
    await page.mouse.move(750, 445)
    await page.mouse.up()
    await page.mouse.wheel(0, -100)
    await page.click('#mode')
    if ((await page.locator('footer span:visible').count()) !== 1) throw Error('Guard toggle failed')
    await page.click('[data-view="-1"]')
    await page.evaluate(() => {
        window.stopResize()
        document.querySelector('header').remove()
        document.querySelector('footer').remove()
        document.querySelector('style').remove()
        document.body.style.margin = 0
    })
    for (const mode of ['compare', 'portrait', 'study', 'turnaround']) {
        await page.evaluate((mode) => window.draw(mode), mode)
        await page.locator('canvas').screenshot({ path: output + '/' + mode + '.png' })
    }
} finally {
    await browser.close()
}
