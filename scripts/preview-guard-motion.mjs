// Generate a portable player. No development server, third-party URLs or game state.
import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const out = process.env.SCREENSHOTS ?? '/tmp/tlb-guard-motion'
await mkdir(out, { recursive: true })
const file = out + '/guard-motion.html'
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js'
window.lib={THREE,GLTFLoader,RoomEnvironment}
`,
    },
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
})
async function player(data) {
    const { THREE: T, GLTFLoader, RoomEnvironment } = window.lib
    const el = (id) => document.getElementById(id)
    const canvas = el('stage')
    const renderer = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(2, devicePixelRatio))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    const scene = new T.Scene()
    scene.background = new T.Color(0xbabbb4)
    const pmrem = new T.PMREMGenerator(renderer)
    const room = new RoomEnvironment()
    scene.environment = pmrem.fromScene(room, 0.04).texture
    room.dispose()
    pmrem.dispose()
    scene.environmentIntensity = 0.52
    const sun = new T.DirectionalLight(0xffeed6, 2.55)
    sun.position.set(-4, 9, 4)
    sun.castShadow = true
    sun.shadow.mapSize.setScalar(2048)
    Object.assign(sun.shadow.camera, { left: -3, right: 3, bottom: -3, top: 3, near: 0.1, far: 18 })
    sun.shadow.normalBias = 0.002
    sun.shadow.bias = -0.00015
    sun.shadow.radius = 4
    const edge = new T.DirectionalLight(0xd1e4ff, 1.2)
    edge.position.set(3, 4, -5)
    scene.add(sun, edge, new T.HemisphereLight(0xe1eeff, 0xd1bc99, 1.25))
    const floor = new T.Group()
    const plane = new T.Mesh(new T.PlaneGeometry(100, 100), new T.ShadowMaterial({ opacity: 0.32 }))
    plane.rotation.x = -Math.PI / 2
    plane.receiveShadow = true
    const grid = new T.GridHelper(12, 24, 0x4e514f, 0x4e514f)
    grid.material.transparent = true
    grid.material.opacity = 0.2
    floor.add(plane, grid)
    scene.add(floor)
    const asset = await new GLTFLoader().loadAsync('data:model/gltf-binary;base64,' + data)
    const guard = asset.scene
    guard.traverse((o) => {
        if (o.isSkinnedMesh) {
            o.castShadow = o.receiveShadow = true
            o.frustumCulled = false
        }
    })
    scene.add(guard)
    const mixer = new T.AnimationMixer(guard)
    const clips = new Map(asset.animations.map((c) => [c.name, c]))
    const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 32)
    let angle = 1.22,
        elev = 0.1,
        zoom = 1,
        playing = true,
        speed = 1,
        time = 0,
        last = 0,
        action,
        duration,
        mode,
        grade = 0
    let distance = 0
    const cycle = () => mode === 'Idle' || mode === 'Walk' || mode === 'Run'
    function render() {
        const width = canvas.clientWidth,
            height = canvas.clientHeight
        const span = Math.max(2.62, ((mode === 'Fall' ? 3.3 : 2.65) * height) / width) / zoom
        const aim = mode === 'Fall' ? 0.78 : 1.04
        camera.left = (-span * width) / height / 2
        camera.right = -camera.left
        camera.top = span / 2
        camera.bottom = -span / 2
        camera.updateProjectionMatrix()
        const z = mode === 'Fall' ? -0.43 : 0.12
        camera.position.set(
            10 * Math.sin(angle) * Math.cos(elev),
            aim + 10 * Math.sin(elev),
            z + 10 * Math.cos(angle) * Math.cos(elev),
        )
        camera.lookAt(0, aim, z)
        // Re-sample the final pose while holding a non-looping clip.
        action.paused = false
        mixer.setTime(Math.min(duration, time))
        // Follow the unit. Move the contact grid instead of translating the world.
        grid.position.z = -((distance + Math.min(1, time / duration) * stride()) % 0.5)
        renderer.render(scene, camera)
        el('seek').value = Math.round(1000 * Math.min(1, time / duration))
        el('clock').textContent = Math.min(time, duration).toFixed(2) + ' / ' + duration.toFixed(2) + ' s'
        el('event').textContent =
            mode === 'Strike'
                ? time < 0.18
                    ? '振りかぶり'
                    : time <= 0.22
                      ? '命中'
                      : time < 0.39
                        ? '振り抜き'
                        : '構えに戻る'
                : ''
    }
    const stride = () => (mode === 'Walk' ? 1.24 : mode === 'Run' ? 1.95 : 0)
    function select(name, slope = grade) {
        mode = name
        const mobile = name === 'Walk' || name === 'Run'
        grade = mobile ? slope : 0
        floor.rotation.x = (-grade * Math.PI) / 180
        grid.visible = mobile
        el('slope').disabled = !mobile
        el('slope').value = String(grade)
        document
            .querySelectorAll('[data-mode]')
            .forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.mode === name)))
        const clip = clips.get(name + (grade === 0 ? '' : grade > 0 ? 'Up' : 'Down'))
        mixer.stopAllAction()
        action = mixer.clipAction(clip)
        action.reset().setLoop(T.LoopOnce, 1)
        action.clampWhenFinished = true
        action.play()
        duration = clip.duration
        time = distance = 0
        render()
    }
    function resize() {
        renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
        render()
    }
    function pause(value) {
        playing = !value
        el('play').textContent = playing ? '一時停止' : '再生'
        last = 0
        if (playing && time >= duration) time = 0
    }
    function tick(now) {
        if (playing && !document.hidden) {
            time += last ? Math.min((now - last) / 1000, 0.08) * speed : 0
            if (time >= duration + (cycle() ? 0 : mode === 'Fall' ? 1.1 : 0.42)) {
                distance = (distance + stride()) % 0.5
                time = cycle() ? time - duration : 0
                action.reset().play()
            }
            render()
        }
        last = now
        requestAnimationFrame(tick)
    }
    for (const btn of document.querySelectorAll('[data-mode]'))
        btn.onclick = () => {
            select(btn.dataset.mode)
            pause(false)
        }
    for (const btn of document.querySelectorAll('[data-angle]'))
        btn.onclick = () => {
            angle = (Number(btn.dataset.angle) * Math.PI) / 2
            elev = 0.08
            zoom = 1
            render()
        }
    el('slope').onchange = (e) => select(mode, Number(e.target.value))
    el('speed').onchange = (e) => (speed = Number(e.target.value))
    el('play').onclick = () => pause(playing)
    el('seek').oninput = (e) => {
        pause(true)
        time = (Number(e.target.value) * duration) / 1000
        action.reset().play()
        render()
    }
    el('impact').onclick = () => {
        select('Strike')
        pause(true)
        time = 0.2
        render()
    }
    let down
    canvas.onpointerdown = (e) => {
        canvas.setPointerCapture(e.pointerId)
        down = [e.clientX, e.clientY, angle, elev]
    }
    canvas.onlostpointercapture = () => {
        down = undefined
    }
    canvas.onpointermove = (e) => {
        if (!down) return
        angle = down[2] - (e.clientX - down[0]) * 0.01
        elev = T.MathUtils.clamp(down[3] + (e.clientY - down[1]) * 0.006, 0, 1.38)
        render()
    }
    canvas.onwheel = (e) => {
        e.preventDefault()
        zoom = T.MathUtils.clamp(zoom * Math.exp(-0.001 * e.deltaY), 0.78, 2.5)
        render()
    }
    window.addEventListener('resize', resize)
    select('Walk')
    resize()
    requestAnimationFrame(tick)
    window.snap = (name, slope, phase, azimuth) => {
        pause(true)
        select(name, slope)
        time = phase * duration
        angle = azimuth
        elev = 0.045
        render()
    }
}
const data = await readFile('assets/blender/guard/guard-motion.glb')
const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>重装剣盾兵　動作確認</title>
<style>
*{box-sizing:border-box}body{margin:0;height:100dvh;background:#1b2426;color:#f2ebdc;font:14px system-ui,sans-serif;display:grid;grid-template-rows:auto minmax(0,1fr) auto}
header,nav,.row{display:flex;align-items:center;gap:7px;flex-wrap:wrap}header{justify-content:space-between;padding:16px 4vw;border-bottom:2px solid #bd9958;gap:14px}
h1{font:600 19px serif;letter-spacing:2px;margin:0}small{display:block;font:10px system-ui;letter-spacing:3px;color:#d5b275;margin-bottom:4px}
button,select{background:#293537;border:1px solid #50605e;color:inherit;border-radius:4px;padding:8px 13px;cursor:pointer;font:inherit}button:hover,button:focus-visible{border-color:#f4c980}button[aria-pressed=true],#play{background:#d9bb85;color:#232522}select:disabled{opacity:.4}
canvas{display:block;min-height:0;width:100%;height:100%;cursor:grab;touch-action:none}canvas:active{cursor:grabbing}
footer{padding:14px 4vw 16px}.row+.row{margin-top:12px}.row input{flex:1;min-width:60px;accent-color:#dbba7c}output{font-variant-numeric:tabular-nums;color:#e5c385}#play{min-width:86px}#event{color:#e5c385}aside{margin-left:auto;color:#adbbb9;font-size:12px}
@media(max-width:650px){button,select{padding:6px 8px}header,footer{padding:10px 3vw}aside{display:none}body{font-size:12px}#play{min-width:64px}}
</style><header><h1><small>THE LAST BATTALION</small>重装剣盾兵　動作確認</h1><nav>
${Object.entries({ Idle: '待機', Draw: '抜剣', Walk: '行軍', Run: '走行', Strike: '斬撃', Block: '防御', Hit: '被弾', Fall: '戦死' })
    .map(([id, label]) => '<button data-mode="' + id + '">' + label + '</button>')
    .join('')}
</nav></header><canvas id="stage"></canvas>
<footer><div class="row"><button id="play">一時停止</button>
<input aria-label="再生位置" type="range" id="seek" min="0" max="1000"><output id="clock"></output>
<select aria-label="再生速度" id="speed"><option value="1">等速</option><option value=".5">0.5 倍</option><option value=".25">0.25 倍</option></select></div>
<div class="row"><button data-angle="0">正面</button><button data-angle="1">側面</button><button data-angle="2">背面</button>
<select id="slope" aria-label="路面"><option value="0">平地</option><option value="10">上り 10°</option><option value="-10">下り 10°</option></select>
<button id="impact">命中で止める</button><span id="event"></span><aside>ドラッグで回転　ホイールで拡大・縮小</aside></div></footer>
<script>${bundle.outputFiles[0].text}
window.ready=(${player})(${JSON.stringify(data.toString('base64'))})
</script></html>`
// The embedded Three.js shader strings contain mixed indentation.
await writeFile(file, html.replace(/[ \t]+$/gm, '').replace(/^ +\t/gm, '\t'))
if (process.argv.includes('--html')) process.exit(0)
const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(pathToFileURL(file).href)
    await page.evaluate(() => window.ready)
    await page.click('#impact')
    if ((await page.textContent('#event')) !== '命中') throw Error('Missing contact frame')
    await page.screenshot({ path: out + '/impact.png' })
    await page.click('[data-mode=Run]')
    await page.selectOption('#slope', '-10')
    await page.click('#play')
    await page.selectOption('#speed', '.25')
    await page.locator('#seek').fill('480')
    await page.click('[data-angle="1"]')
    for (const mode of ['Walk', 'Run', 'Idle', 'Draw', 'Strike', 'Block', 'Hit', 'Fall']) {
        await page.click('[data-mode=' + mode + ']')
        if (mode === 'Walk' || mode === 'Run') {
            for (const slope of ['10', '-10', '0']) await page.selectOption('#slope', slope)
        }
        await page.click('#play')
        await page.locator('#seek').fill('500')
    }
    const sheet = await page.evaluate(() => {
        const c = document.createElement('canvas')
        const w = 374,
            h = 340
        const rows = [
            ['Walk', 0, [0, 0.15, 0.32, 0.5, 0.77]],
            ['Run', 10, [0, 0.2, 0.4, 0.6, 0.8]],
            ['Strike', 0, [0, 6 / 39, 12 / 39, 18 / 39, 30 / 39]],
            ['Fall', 0, [0, 0.37, 0.56, 0.72, 1]],
        ]
        c.width = w * 5
        c.height = (h + 38) * rows.length
        const ctx = c.getContext('2d'),
            src = document.getElementById('stage')
        const labels = ['行軍　｜　平地', '走行　｜　上り 10°', '斬撃　｜　3 コマ目で命中', '戦死　｜　後方への転倒']
        rows.forEach(([name, slope, times], j) =>
            times.forEach((phase, i) => {
                const y = j * (h + 38)
                if (!i) {
                    ctx.fillStyle = '#1b2426'
                    ctx.fillRect(0, y, c.width, 38)
                    ctx.fillStyle = '#eed5aa'
                    ctx.font = 'bold 18px sans-serif'
                    ctx.fillText(labels[j], 20, y + 26)
                }
                window.snap(name, slope, phase, Math.PI / 2)
                const width = (src.height * w) / h
                ctx.drawImage(src, (src.width - width) / 2, 0, width, src.height, i * w, y + 38, w, h)
            }),
        )
        return c.toDataURL()
    })
    if (errors.length) throw Error(errors.join('\n'))
    await writeFile(out + '/motion.png', Buffer.from(sheet.split(',')[1], 'base64'))
} finally {
    await browser.close()
}
