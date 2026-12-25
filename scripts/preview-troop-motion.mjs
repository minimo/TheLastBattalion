// Generate a portable motion viewer using the same meshes, pose textures,
// instance attributes and shadow pass as the battlefield. Run at repository root.
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            import * as T from 'three'
            import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
            import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
            import { createTroopRenderer } from './app/render/three/troopRenderer'
            import { createArmyVisibility } from './app/render/three/armyVisibility'
            import { guardModel } from './app/render/three/guardModel'
            import { rigs } from './app/render/three/troopRig'
            import { strideLength } from './app/render/three/troopGait'
            import { prepareDuration } from './app/game/weapon'
            import { contactTime, previewWeapon } from './app/render/three/weaponPreview'
            import { METER } from './app/game/dimensions'
            import { createArrowGeometry } from './app/render/three/unitModels'
            import { launchSocket } from './app/render/three/troopMotion'
            import { launchWidth } from './app/render/three/archery'
            window.studio = {T, prepareDuration, contactTime, previewWeapon, createArrowGeometry, launchSocket, launchWidth, RoomEnvironment, OrbitControls, createTroopRenderer, createArmyVisibility, guardModel, rigs, strideLength, METER}
        `,
    },
    bundle: true,
    minify: true,
    write: false,
    format: 'iife',
})

async function player(assets) {
    const {
        T, prepareDuration, contactTime, previewWeapon,
        RoomEnvironment,
        OrbitControls,
        launchSocket,
        launchWidth,
        createArrowGeometry,
        createTroopRenderer,
        createArmyVisibility,
        guardModel,
        rigs,
        strideLength,
        METER,
    } = window.studio
    const el = (id) => document.getElementById(id)
    const canvas = el('stage')
    const renderer = new T.WebGLRenderer({ canvas, antialias: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    const scene = new T.Scene()
    scene.background = new T.Color(0xc8c5bb)
    scene.fog = new T.Fog(scene.background, 38, 90)
    const room = new RoomEnvironment(),
        pmrem = new T.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(room, 0.04).texture
    room.dispose()
    pmrem.dispose()
    scene.environmentIntensity = 0.5
    const light = new T.DirectionalLight(0xffebd1, 3.1)
    light.position.set(-13, 21, 12)
    light.castShadow = true
    light.shadow.mapSize.setScalar(2048)
    Object.assign(light.shadow.camera, { left: -17, right: 17, top: 17, bottom: -17, near: 0.1, far: 65 })
    light.shadow.normalBias = 0.015
    light.shadow.bias = -0.00015
    const floor = new T.Mesh(new T.PlaneGeometry(220, 220), new T.MeshStandardMaterial({ color: 0x8f9087, roughness: 1 }))
    floor.rotation.x = -Math.PI / 2
    floor.receiveShadow = true
    const grid = new T.GridHelper(180, 180, 0x81837c, 0x81837c)
    grid.position.y = 0.008
    grid.material.transparent = true
    grid.material.opacity = 0.44
    const ground = new T.Group(),
        group = new T.Group()
    ground.add(floor, grid)
    scene.add(group, light, new T.HemisphereLight(0xdceaff, 0x796c5b, 1.85), ground)
    const tread = .72 * METER, rise = .16 * METER
    const steps = new T.InstancedMesh(new T.BoxGeometry(180, rise, tread), floor.material, 61)
    for (let i = -30; i <= 30; i++)
        steps.setMatrixAt(i+30, new T.Matrix4().makeTranslation(0, (i-.5)*rise, (i+.5)*tread))
    steps.receiveShadow = true
    scene.add(steps)
    const camera = new T.PerspectiveCamera(34, 1, 0.1, 200)
    const controls = new OrbitControls(camera, canvas)
    controls.minDistance = 5
    controls.maxDistance = 46
    controls.maxPolarAngle = Math.PI / 2 - 0.01
    controls.enablePan = false
    const view = { camera: new T.PerspectiveCamera(42, 1, 1, 5000), light, viewportHeight: 720, guardDetail: true }
    const visibility = createArmyVisibility()
    const grade = Math.tan(Math.PI / 18)
    let gx = 0,
        gz = 0,
        radius = 0,
        seek = true
    const surface = (x, z) => steps.visible ? Math.floor((z + .127 * METER) / tread) * rise : gx * x + gz * z
    const loader = new T.TextureLoader()
    const [map, color, normal, orm] = await Promise.all(assets.maps.map((url) => loader.loadAsync(url)))
    map.colorSpace = T.SRGBColorSpace
    const bytes = Uint8Array.from(atob(assets.guard), (ch) => ch.charCodeAt(0)).buffer
    const atlas = new T.MeshStandardMaterial()
    const arrow = new T.Mesh(createArrowGeometry(), new T.MeshStandardMaterial({ vertexColors: true }))
    group.add(arrow)
    const army = createTroopRenderer(group, async (core) => guardModel(bytes, color, normal, orm, core), atlas)
    atlas.map = map
    let s,
        rig,
        level,
        mode,
        stride,
        duration,
        prepare,
        contact,
        clock = 0,
        playing = true,
        dirty = true
    function resetView(angle) {
        const falling = mode.startsWith('death')
        const z = falling ? 0 : rig.pike || rig.type === 'cavalry' ? 3 : 0
        const distance = Math.max(rig.height * (falling ? 3.3 : 2.2), (rig.rider || rig.pike ? 33 : 19) / camera.aspect)
        const upright = (rig.pike || rig.lancer) && !falling
        const target = rig.height * (falling ? .32 : upright ? .87 : .49)
        const range = upright ? Math.max(distance, rig.height * 3.6) : distance
        controls.target.set(0, target, z)
        camera.position.set(range * Math.sin(angle), target + range * (falling ? .5 : .115), z + range * Math.cos(angle))
        controls.update()
    }
    function resize() {
        renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
        camera.aspect = canvas.clientWidth / canvas.clientHeight
        camera.updateProjectionMatrix()
        dirty = true
    }
    function select(reset) {
        const owner = el('owner').value,
            type = el('unit').value
        rig = rigs[owner][type]
        el('unit').options[0].textContent = owner === 'player' ? '重装剣盾兵' : 'オーク歩兵'
        const noAttack = rig.pack || type === 'scout'
        el('attack').disabled = noAttack
        el('close').disabled = noAttack || rig.bow || type === 'engineer'
        el('build').disabled = el('demolish').disabled = type !== 'engineer'
        el('deliver').disabled = !rig.pack
        el('block').disabled = !rig.pike && type !== 'infantry'
        if (el('mode').selectedOptions[0].disabled) el('mode').value = 'walk'
        const wasFalling = mode?.startsWith('death')
        mode = el('mode').value
        const falling = mode.startsWith('death')
        reset ||= wasFalling !== falling
        level = Number(el('level').value)
        const route = el('route').value
        steps.visible = route === 'steps'
        ground.visible = !steps.visible
        gx = route === 'cross' ? grade : 0
        gz = route === 'steep' ? Math.tan(28 * Math.PI / 180) : route === 'up' ? grade : route === 'down' ? -grade : 0
        ground.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), new T.Vector3(-gx, 1, -gz).normalize())
        ground.scale.set(Math.hypot(1, gx), 1, Math.hypot(1, gz))
        const run = mode === 'run',
            moving = run || mode === 'walk' || mode === 'transition'
        const turns = ['left','right','tightLeft','tightRight']
        for (const id of turns) el(id).disabled = !moving
        if (!moving && turns.includes(route)) el('route').value = 'flat'
        const turn = turns.indexOf(route)
        const size = turn >= 2 ? (rig.rider ? 1.35 : .72) : (rig.rider ? 3 : 2)
        radius = !moving || turn < 0 ? 0 : (turn % 2 ? 1 : -1) * size * METER
        seek = true
        stride = moving ? strideLength(rig.rider, run, rig.scale) : 0
        prepare = ['attack', 'close'].includes(mode) ? prepareDuration(rig) : 0
        contact = prepare ? contactTime(rig) : 0.2
        duration = mode === 'transition' ? 4 : moving ? stride / (rig.rider ? (run ? 20 : 9) : run ? 15 : 6)
            : falling ? 2.4 : mode === 'idle' ? 12.8 : mode === 'tired' ? 2
            : mode === 'deliver' ? 1.6 : contact + (rig.bow ? 0.7 : 0.45)
        s = {
            id: 1,
            owner,
            type,
            x: 0,
            y: 0,
            heading: 0,
            hp: 100,
            arrows: 10,
            vx: 0,
            vy: moving ? (run ? 18 : 6) : 0,
            moving,
            state: moving ? 'advance' : falling ? 'dead' : mode === 'tired' || mode === 'idle' ? 'hold' : 'fight',
            tired: mode === 'tired',
            task: ['build', 'demolish', 'deliver'].includes(mode) ? mode : undefined,
            crowding: mode === 'close' ? 1 : 0,
            aim: rig.bow ? 0.19 : 0,
        }
        el('impact').disabled = moving
        const notes = {
            idle: rig.id < 0 ? '納刀して待機' : rig.pike || rig.lancer ? '槍を立てて待機' : rig.bow ? '弓を横に携えて待機' : '呼吸・重心移動・左右の警戒', tired: '疲労時の前傾と息継ぎ',
            close: '密集時の攻撃', build: '建設・修理', demolish: '解体', deliver: '腰袋を取る → 手渡す',
            block: '盾受け', hitFront: '正面から被弾', hitRear: '背後から被弾', hit: '右から被弾', hitLeft: '左から被弾',
        }
        el('impact').textContent = falling ? '倒れた姿勢で止める' : moving ? '命中で止める' : notes[mode] ? '要所で止める' : rig.bow ? '発射で止める' : '命中で止める'
        el('note').textContent = mode === 'transition'
            ? (rig.pike || rig.lancer || rig.type === 'infantry' ? '発進 → 加速・構え → すれ違い → 武器を戻して停止' : '発進 → 加速 → すれ違い → 停止')
            : moving
            ? '1周期 ' + (stride / METER).toFixed(2) + ' m　／　1マス 25 cm'
            : falling ? (rig.rider ? '乗騎と共に横転' : '被弾 → 転倒 → 静止') : notes[mode] ?? (rig.bow
              ? '弓を起こす → 矢をつがえる → 引き絞る → 発射'
              : rig.id < 0 ? '抜剣 → 構え → 斬撃 → 構えに戻る'
              : rig.pike || rig.lancer ? '槍を倒す → 構え → 突き → 構えに戻る'
              : '振りかぶり → 命中 → 振り抜き → 復帰')
        if (reset) resetView(1.27)
        dirty = true
    }
    // Follow the soldier in the inspection camera while the game renderer
    // receives the actual world path, heading, ground height and gait.
    function sample(cycle, warmup = false) {
        const t = cycle % 1
        // Integrate the same cosine speed used for the walk/run threshold.
        const changing = mode === 'transition'
        const mean = rig.rider ? 10 : 7.5
        const u = Math.max(0, Math.min(1, (t - 0.1) / 0.8))
        const phase = 2 * Math.PI * u
        s.gait = changing ? duration * 0.8 * mean * (Math.floor(cycle) + u - Math.sin(phase) / (2 * Math.PI)) : cycle * stride
        if (changing) {
            s.moving = u > 0 && u < 1
            s.state = s.moving ? 'advance' : 'hold'
            const ready = Math.max(0, Math.min(1, (t - 0.21) / 0.17, (0.79 - t) / 0.17))
            s.weaponReady = rig.lancer || rig.pike || rig.type === 'infantry' ? ready : 0
            s.yieldSide = Math.max(0, 1 - Math.abs(t - 0.5) * 10)
        }
        s.heading = radius ? s.gait / radius : 0
        s.x = radius ? radius * (1 - Math.cos(s.heading)) : 0
        s.y = radius ? radius * Math.sin(s.heading) : s.gait
        const speed = changing ? mean * (1 - Math.cos(phase)) : stride / duration
        s.vx = speed * Math.sin(s.heading)
        s.vy = speed * Math.cos(s.heading)
        const striking = ['attack', 'build', 'demolish', 'close'].includes(mode)
        const start = (cycle - t) * duration
        if (mode.startsWith('death')) {
            s.deathTime = start
            s.impact = {time: start, shield: false,
                front: mode === 'death' ? 1 : mode === 'deathRear' ? -1 : 0,
                side: mode === 'deathLeft' ? -1 : mode === 'deathRight' ? 1 : 0}
        }
        if (mode === 'deliver') s.deliveryStart = start
        if (['hitFront','hitRear'].includes(mode)) {
            s.state = 'hold'
            s.impact = {time: start + 0.1, side: 0, front: mode === 'hitRear' ? -1 : 1, shield: false}
        }
        if (['block','hit','hitLeft'].includes(mode)) {
            s.state = 'hold'
            s.impact = {time: start + 0.1, side: mode === 'hitLeft' ? -1 : 1, shield: mode === 'block'}
        }
        if (prepare) previewWeapon(s, t * duration, false)
        else {
            s.attackTimer = striking ? contact - t * duration : 1
            s.swing = s.attackTimer <= 0 ? Math.max(0, duration * (1 - t)) : 0
        }
        const y = surface(s.x, s.y)
        group.position.set(-s.x, -y, -s.y)
        if (steps.visible) steps.position.z = -((s.y + .127 * METER) % tread)
        grid.position.set(-(s.x % 1), 0.008, -(s.y % 1))
        view.camera.position.set(s.x, y + rig.height / 2, s.y + ([28, 46, 88, 196, 610][level] * rig.height) / 7)
        view.camera.lookAt(s.x, y + rig.height / 2, s.y)
        visibility.prepare([s], surface, cycle * duration, () => rig.radius, view)
        army.select([s], visibility, view)
        const actual = army.write(s, y, cycle * duration, surface, visibility, true)
        army.finish()
        arrow.visible = rig.bow && mode === 'attack' && s.swing > 0.52
        if (arrow.visible) {
            const { nock, axis, scale } = launchSocket(rig, s, y - army.bowDrop(s.id))
            arrow.position.copy(nock).addScaledVector(axis, 2.4 * scale + 65 * (0.7 - s.swing))
            arrow.scale.set(scale * launchWidth, scale * launchWidth, scale)
            arrow.lookAt(nock.copy(arrow.position).add(axis))
        }
        if (!warmup && actual !== level) throw Error('Unexpected LOD ' + actual)
    }
    function draw() {
        const t = clock % 1
        // A scrub can start mid-stance. Replay from the previous landing.
        if (seek && mode === 'transition') {
            // Recreate the two changes of stride when seeking in either direction.
            s = { ...s }
            const start = Math.floor(clock)
            for (let i = 0; start + i / 96 < clock; i++) sample(start + i / 96)
        } else if (seek && clock > 0 && s.moving && level < 3) {
            // A slider change can arrive before the first animation frame.
            // Anchor the opening stance exactly as ordinary playback does.
            if (!radius || clock <= 30 / 48) sample(0)
            if (radius) {
                for (let i = 30; i > 0; i--) if (clock > i / 48) sample(clock - i / 48)
            }
        }
        seek = false
        sample(clock)
        renderer.render(scene, camera)
        el('progress').value = t
        el('percent').value = Math.round(t * 100) + '%'
        dirty = false
    }
    function play(active) {
        playing = active
        el('play').textContent = playing ? '一時停止' : '再生'
        dirty = true
    }
    resize()
    // Request the resident guard's two detailed ranges before playback.
    select(false)
    sample(0, true)
    await Promise.resolve()
    select(true)
    new ResizeObserver(resize).observe(canvas)
    controls.addEventListener('change', () => {
        dirty = true
    })
    for (const id of ['owner', 'unit', 'mode', 'level', 'route'])
        el(id).onchange = () => {
            if (id !== 'level') clock = 0
            select(id === 'owner' || id === 'unit')
        }
    el('side').onclick = () => resetView(Math.PI / 2)
    el('front').onclick = () => resetView(0.08)
    el('play').onclick = () => play(!playing)
    el('progress').oninput = () => {
        play(false)
        seek = true
        clock = Number(el('progress').value)
    }
    el('impact').onclick = () => {
        play(false)
        const key = mode.startsWith('death') ? 1.65 : mode === 'idle' ? 4.8 : mode === 'tired' ? 1.5
            : mode === 'deliver' ? 0.95 : ['block', 'hit', 'hitLeft'].includes(mode) ? 0.21 : contact
        clock = (key + 1e-8) / duration
    }
    let last = performance.now()
    function tick(now) {
        if (playing) clock += (Math.min(0.05, (now - last) / 1000) * Number(el('speed').value)) / duration
        last = now
        if (playing || dirty) draw()
        requestAnimationFrame(tick)
    }
    draw()
    el('loading').remove()
    requestAnimationFrame(tick)
}

const asset = async (file) => (await readFile('public/assets/units/' + file)).toString('base64')
const maps = await Promise.all(
    ['unit-albedo', 'guard/Albedo', 'guard/Normal', 'guard/ORM'].map(
        async (file) => 'data:image/png;base64,' + (await asset(file + '.png')),
    ),
)
const data = { maps, guard: await asset('guard/guard.bin') }
const html = `<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>部隊の動作確認 | The Last Battalion</title>
<style>
*{box-sizing:border-box}body{margin:0;display:grid;grid-template-rows:auto minmax(0,1fr) auto;height:100dvh;background:#171d21;color:#f4f0e9;font:14px system-ui,sans-serif}
header,footer,section{display:flex;align-items:center;gap:10px;flex-wrap:wrap}header,footer{padding:15px clamp(12px,3vw,46px)}
h1{font:600 20px serif;letter-spacing:.08em;margin:0 auto 0 0}small{color:#d2ae73;display:block;font:11px system-ui;letter-spacing:.16em}
canvas{width:100%;height:100%;cursor:grab;display:block}button,select{border-radius:5px;background:#283136;color:inherit;font:inherit;border:1px solid #475358;padding:8px 12px;cursor:pointer}
button:hover,select:hover{border-color:#caa368}button:disabled{opacity:.4;cursor:default}#play{background:#ebcc94;color:#201e1a;font-weight:650;min-width:86px}input{accent-color:#dfba79;flex:1;min-width:110px}
output{min-width:42px;font-variant-numeric:tabular-nums}section{width:100%;color:#c2cacc;font-size:13px;justify-content:space-between}
#loading{position:fixed;inset:0;display:grid;place-items:center;background:#171d21}
@media(max-width:720px){h1{width:100%;font-size:17px}small{display:none}body{font-size:12px}header,footer{padding:9px;gap:6px}button,select{padding:6px}section{font-size:11px}section span:last-child{display:none}}
</style>
<header><h1><small>THE LAST BATTALION</small>部隊の動作確認</h1>
<select aria-label="陣営" id="owner"><option value="player">人間軍</option><option value="cpu">魔王軍</option></select>
<select aria-label="兵種" id="unit"><option value="infantry">重装歩兵</option><option value="pikeman">槍兵</option><option value="archer">弓兵</option><option value="supply">補給兵</option><option value="engineer">工兵</option><option value="cavalry">騎兵</option><option value="scout">偵察兵</option></select>
<select aria-label="動作" id="mode"><option value="walk">歩行</option><option value="run">走行</option><option value="transition">加減速・持ち替え</option><option value="idle">待機・警戒</option><option value="tired">疲労</option><option id="attack" value="attack">攻撃</option>
<option id="close" value="close">密集時の攻撃</option><option id="block" value="block">盾受け</option>
<option id="build" value="build">建設</option><option id="demolish" value="demolish">解体</option>
<option id="deliver" value="deliver">補給</option><option value="hitFront">正面から被弾</option><option value="hitRear">背後から被弾</option><option value="hitLeft">左から被弾</option><option value="hit">右から被弾</option>
<option value="death">戦死・正面から</option><option value="deathRear">戦死・背後から</option>
<option value="deathLeft">戦死・左から</option><option value="deathRight">戦死・右から</option></select>
<select aria-label="地形と進路" id="route"><option value="flat">平地</option><option value="up">上り 10°</option><option value="down">下り 10°</option><option value="cross">横傾斜 10°</option><option id="left" value="left">左旋回</option><option id="right" value="right">右旋回</option>
<option value="steep">急斜面 28°</option><option value="steps">段差 16 cm</option>
<option id="tightLeft" value="tightLeft">左急旋回</option><option id="tightRight" value="tightRight">右急旋回</option></select>
<select aria-label="詳細度" id="level">${[0, 1, 2, 3, 4].map((i) => '<option value="' + i + '">LOD ' + i + '</option>').join('')}</select>
<div style="display:flex;gap:6px"><button id="front">正面</button><button id="side">側面</button></div></header>
<canvas id="stage"></canvas>
<footer><button id="play">一時停止</button><select id="speed" aria-label="再生速度"><option value="0.25">0.25倍</option><option value="0.5">0.5倍</option><option value="1" selected>1倍</option></select>
<input type="range" id="progress" min="0" max="0.9999" step="0.0001" aria-label="動作の進行度"><output id="percent"></output>
<button id="impact">命中で止める</button><section><span id="note"></span><span>ドラッグで回転　ホイールで拡大・縮小</span></section></footer>
<div id="loading">モデルを読み込んでいます…</div>
<script>${bundle.outputFiles[0].text.replaceAll('</script', '<\\/script')}
;(${player.toString()})(${JSON.stringify(data)}).catch(error=>{document.getElementById('loading').textContent=error.message;throw error})
</script></html>`
await mkdir('output', { recursive: true })
await writeFile('output/troop-motion.html', html)
