// npm run dev (localhost:8100), then run with Playwright available on NODE_PATH.
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)('playwright')
const frames = Number(process.env.FRAMES ?? 120)
const checkpoints = process.env.BATTLE_AT?.split(',').map(Number)
const mass = Number(process.env.MASS ?? 0)
if (!Number.isInteger(mass) || mass < 0 || mass > 20000) throw new Error('MASS must be 0–20000')
const massFog = process.env.MASS_FOG === '1'
if (massFog && !mass) throw new Error('MASS_FOG requires MASS')
const checkShadows = process.env.CHECK_SHADOW_REUSE === '1'
if (checkShadows && (!mass || mass < 1000 || process.env.QUALITY === 'high'))
    throw new Error('CHECK_SHADOW_REUSE requires MASS >= 1000 at low or standard quality')
const checkUploads = process.env.CHECK_UPLOADS === '1'
if (checkUploads && !mass) throw new Error('CHECK_UPLOADS requires MASS')
const mixed = process.env.MIXED === '1'
const melee = process.env.MELEE === '1'
const meleeCount = Number(process.env.MELEE_COUNT ?? 2400)
if (![2400, 10000].includes(meleeCount)) throw new Error('MELEE_COUNT must be 2400 or 10000')
const rest = melee && process.env.MELEE_REST === '1'
const idle = melee && process.env.MELEE_IDLE === '1'
if (melee && (mixed || process.env.FORMATION === '1')) throw new Error('Use MELEE alone')
const formation = melee || mixed || process.env.FORMATION === '1'
const guard = process.env.GUARD ?? '1'
if (!['0', '1'].includes(guard)) throw new Error('GUARD must be 0 or 1')
if (formation && (mass || checkpoints || process.env.FORTS === '1' || process.env.DETAILS === '1')) {
    throw new Error('Incompatible stress tests')
}
const playing = formation || mass > 0 || !!checkpoints || process.env.PLAYING === '1'
if (checkpoints?.some((t, i) => !Number.isInteger(t) || t < 0 || t > 900 || (i && t - checkpoints[i - 1] < frames / 120))) {
    throw new Error('BATTLE_AT needs non-overlapping windows at whole seconds from 0 to 900')
}
const forts = process.env.FORTS === '1'
const time = process.env.START_TIME ?? 'noon'
if (!['dawn', 'noon', 'dusk', 'midnight'].includes(time)) throw new Error('Unknown START_TIME')
if ((checkpoints || mass) && (forts || process.env.DETAILS === '1' || (mass && checkpoints))) {
    throw new Error('Use only one of BATTLE_AT, MASS, FORTS or DETAILS for a stress test')
}
const quality = process.env.QUALITY ?? 'standard'
if (!['low', 'standard', 'high'].includes(quality)) throw new Error('QUALITY must be low, standard or high')
const output = process.env.SCREENSHOTS
const details = process.env.DETAILS === '1'
if (!Number.isInteger(frames) || frames < 2 || frames > 3600) throw new Error('FRAMES must be 2–3600')
if (output) await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: Number(process.env.DPR ?? 1) })
    const errors = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => {
        if (m.type() !== 'error') return
        if (/WebGL|shader/i.test(m.text())) errors.push(m.text())
        console.error(m.text().slice(0, 600))
    })
    await page.addInitScript(level => localStorage.setItem('tlb.graphics.quality', level), quality)
    if (formation || checkUploads || checkShadows) await page.addInitScript(() => {
        window.__THREE_DEVTOOLS__ = new EventTarget()
        window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
            if (detail.isScene) (window.scenes ??= []).push(detail)
            if (detail.isWebGLRenderer) window.gameRenderer = detail
        })
    })
    await page.goto('http://localhost:8100/?guard=' + guard)
    await page.waitForFunction(() => window.__tlbProfile && window.__tlbView, null, { timeout: 60000 })
    const gpu = await page.evaluate(() => {
        const gl = document.querySelector('canvas[data-engine]')?.getContext('webgl2')
        const ext = gl?.getExtension('WEBGL_debug_renderer_info')
        return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown'
    })
    console.error(browser.version(), gpu)
    const wait = n => page.evaluate(async count => {
        for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
    }, n)
    const args = process.argv.slice(2)
    const defaults = formation || checkpoints || mass ? ['standard'] : forts ? ['field', 'defense', 'siege'] : ['standard', 'greatRiver', 'forest', 'wasteland', 'snowfield']
    for (const scenario of args.length ? args : defaults) {
        // MASS=10000 ... standard siege compares the same march with camps and a castle.
        const mode = forts ? scenario : mass && scenario === 'siege' ? 'siege' : 'field'
        if (forts && !defaults.includes(mode)) throw new Error('Expected field, defense or siege')
        const map = mode === 'siege' ? 'demonland' : forts ? 'standard' : scenario
        await page.evaluate(({ type, mode, playing, time, replay }) => {
            const store = window.__tlbStore
            store.startGame('1', mode, type, false, time, 'clear')
            if (!playing) store.pauseGame()
            if (replay) {
                // This page belongs to Playwright. Control simulation time independently of GPU speed.
                window.__tick = store.update
                store.setGameSpeed(1)
                store.update = () => {}
                store.revealEnemies = true
                store.orderArmy('charge')
            }
        }, { type: map, mode, playing, time, replay: !!checkpoints })
        if (mass) await page.evaluate(({count, massFog}) => {
            // Synthetic rendering test. Keep the real terrain, light and unit renderer, and replace simulation only in this tab.
            const store = window.__tlbStore, battle = store.battle
            const templates = [...new Map(battle.soldiers.map(s => [s.owner + s.type, s])).values()]
            const x = (battle.homes.player.x + battle.homes.cpu.x) / 2
            const z = (battle.homes.player.y + battle.homes.cpu.y) / 2
            const width = Math.ceil(Math.sqrt(count * 1.5)), depth = Math.ceil(count / width)
            battle.soldiers = Array.from({ length: count }, (_, id) => ({
                ...templates[id % templates.length], id: 100000 + id, state: 'advance', moving: true,
                heading: id % 2 ? 0 : Math.PI, vx: 0, vy: id % 2 ? 6 : -6, gait: 0, swing: 0,
                x: x + (id % width - width / 2) * 4.5, y: z + (Math.floor(id / width) - depth / 2) * 4.5,
            }))
            // Keep a stable mixture of spotted and hidden enemies across all frames.
            if (massFog) {
                for (const s of battle.soldiers) s.spottedUntil = s.id % 5 === 0 ? -1 : Infinity
            }
            store.revealEnemies = !massFog
            window.__tick = store.update
            store.update = () => {
                battle.time += 1 / 60
                for (const s of battle.soldiers) { s.gait += .1; s.y += s.vy / 60 }
            }
            window.__tlbView(x, 14, z, 0, 570, 235)
        }, {count: mass, massFog})
        await wait(10)
        if (formation) {
            await page.evaluate(({ mixed, melee, meleeCount, crowded }) => {
                const store = window.__tlbStore, battle = store.battle
                const base = battle.soldiers.find(s => s.owner === 'player' && s.type === 'infantry')
                const home = battle.homes.player, x = home.x + home.front * 410, z = home.y + 210
                if (melee) {
                    // Opposing ranks strike in place, on the real terrain. Keep the same
                    // IDs, coverage and attack phases on every pass, independent of FPS.
                    const types = ['pikeman', 'infantry', 'infantry', 'engineer', 'infantry', 'cavalry', 'pikeman']
                    const columns = meleeCount === 10000 ? 100 : 60
                    battle.soldiers = Array.from({ length: meleeCount }, (_, i) => {
                        const row = Math.floor(i / columns), col = i % columns
                        return {
                            ...base, id: 100000 + i, owner: row % 2 ? 'cpu' : 'player', type: types[(col + row) % types.length],
                            x: x + (col - (columns - 1) / 2) * 4.5, y: z + (row - (meleeCount / columns - 1) / 2) * 5.5,
                            // Alternate free and restricted swings without running the collision solver.
                            ...(crowded ? { crowding: col % 2 } : {}),
                            state: 'fight', heading: row % 2 ? Math.PI : 0, moving: false, vx: 0, vy: 0, swing: 0,
                        }
                    })
                } else battle.soldiers = Array.from({ length: 70 }, (_, i) => ({
                    ...base,
                    ...(mixed ? {owner: Math.floor(i / 7) % 2 ? 'cpu' : 'player',
                        type: ['pikeman','supply','infantry','archer','engineer','scout','cavalry'][i%7]} : {}),
                    id: 100000 + i, x: x + (i % 10 - 4.5) * 6.8, y: z - Math.floor(i / 10) * 7,
                    state: 'advance', heading: 0, gait: 0, swing: 0, moving: true, vx: 0, vy: 6,
                }))
                store.revealEnemies = true
                window.__tick = store.update
                let tick = 0
                // Fixed formation with moving legs keeps per-frame coverage identical across trials.
                store.update = () => {
                    if (melee && !window.runMelee) return
                    battle.time += 1 / 60
                    if (melee) {
                        if (battle.soldiers[0].state === 'hold') return
                        tick++
                        for (const s of battle.soldiers) s.swing = Math.max(0, 27 - (tick + s.id * 17) % 54) / 60
                    } else for (const s of battle.soldiers) s.gait += .1
                }
                const canvas = window.gameRenderer.domElement
                canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647'
                document.body.append(canvas)
                let ground
                window.formationView = view => {
                    if (melee) {
                        tick = 0
                        battle.time = 0
                        // A resting formation keeps breathing. The existing idle test freezes combat time.
                        for (const s of battle.soldiers) {
                            s.swing = 0
                            s.state = view === 'melee-rest' ? 'hold' : 'fight'
                            s.tired = view === 'melee-rest' && s.id % 3 === 0
                        }
                        const [dx, dy, dz] = view === 'melee-all' ? [0, 900, 140] : view === 'melee-close' ? [-12, 22, 42] : [-48, 105, 118]
                        window.__tlbView(x, 14, z, dx, dy, dz)
                        return
                    }
                    const army = window.scenes.find(s => s.getObjectByName('army')).getObjectByName('army')
                    const body = army.children.find(o => o.geometry?.name.startsWith('guard') && o.visible)
                    ground ??= body.geometry.getAttribute('guardRoot').getY(0)
                    const [dy, dz] = view === 'zoom-far' ? (mixed ? [340, 590] : [260, 460]) : view === 'zoom-out' ? [66, 112] : [10, 32]
                    window.__tlbView(x, ground + 3.5, z, -8, dy, dz)
                }
            }, { mixed, melee, meleeCount, crowded: process.env.MELEE_CROWD === '1' })
            await wait(8)
        }
        const views = melee ? [
            ...(meleeCount === 10000 ? ['melee-all'] : []), 'melee-wide', 'melee-close',
            ...(idle ? ['melee-idle'] : []), ...(rest ? ['melee-rest'] : []),
        ] : formation ? ['formation', 'zoom-out', 'zoom-far', 'zoom-in'] : mass ? [`mass-${mass}${massFog ? '-fog' : ''}`]
            : checkpoints ? checkpoints.map(t => `battle-${t}`)
            : forts ? ['overview', 'entrance', 'interior']
            : playing ? ['overview'] : ['overview', 'close']
        if (details) views.push('gate', 'skyline', ...(map === 'greatRiver' ? ['bridge'] : []))
        if (details && ['greatRiver', 'snowfield'].includes(map)) views.push('bank')
        for (const view of views) {
            let summary
            if (checkpoints) {
                summary = await page.evaluate(async seconds => {
                    const store = window.__tlbStore, battle = store.battle
                    let steps = 0
                    while (battle.time + .025 < seconds && store.status === 'playing') {
                        store.step(.05)
                        if (++steps % 200 === 0) await new Promise(requestAnimationFrame)
                    }
                    if (store.status !== 'playing') return null
                    store.refresh()
                    const fighting = battle.soldiers.filter(s => s.state === 'fight')
                    const melee = fighting.filter(s => s.type !== 'archer')
                    if (fighting.length) {
                        // Aim at the densest group of combatants; a distant skirmish should not pull the camera away.
                        const cells = new Map()
                        for (const s of melee.length ? melee : fighting) {
                            const key = Math.floor(s.x / 192) + ',' + Math.floor(s.y / 192)
                            if (!cells.has(key)) cells.set(key, { x: 0, z: 0, count: 0 })
                            const cell = cells.get(key)
                            cell.x += s.x; cell.z += s.y; cell.count++
                        }
                        const focus = [...cells.values()].sort((a, b) => b.count - a.count)[0]
                        window.__tlbView(focus.x / focus.count, 14, focus.z / focus.count, -138, 186, 213)
                    }
                    return { seconds: battle.time, fighting: fighting.length, melee: melee.length,
                        alive: battle.soldiers.filter(s => s.state !== 'dead').length }
                }, Number(view.slice(7)))
                if (!summary) { console.error('Battle finished before', view); break }
                console.error('Checkpoint', summary)
            }
            if (forts && view !== 'overview') await page.evaluate(({ mode, view }) => {
                const store = window.__tlbStore
                const castle = mode !== 'field'
                const { x, y, front, groundHeight } = store.battle.forts.find(f =>
                    castle ? f.kind === 'castle' : f.owner === 'player')
                store.revealEnemies = true
                // ローカルの前方・高さ・横方向を、守備側の向きに合わせる。
                const [u, h, v, dx, dy, dz] = castle
                    ? view === 'entrance' ? [360, 49, 0, 209, 68, 85] : [0, 133, 0, 548, 248, -307]
                    : view === 'entrance' ? [269, 12, 0, 122, 42, 51] : [-201, 11, -50, 140, 72, 56]
                window.__tlbView(x + front * u, groundHeight + h, y + front * v, front * dx, dy, front * dz)
            }, { mode, view })
            if (view === 'close') await page.evaluate(() => {
                const { x, y, front } = window.__tlbStore.battle.homes.player
                window.__tlbView(x + front * 180, 24, y, -front * 120, 71, 0)
            })
            if (view === 'gate') await page.evaluate(() => {
                const { x, y, front, groundHeight } = window.__tlbStore.battle.forts[0]
                window.__tlbView(x + front * 260, groundHeight + 8, y, front * 155, 87, 60)
            })
            if (view === 'skyline') await page.evaluate(() => {
                const { x, y, front, groundHeight } = window.__tlbStore.battle.forts[0]
                window.__tlbView(x + front * 260, groundHeight + 38, y, front * 155, 36, 60)
            })
            if (view === 'bridge') await page.evaluate(() => {
                const { mapGrid } = window.__tlbStore
                const tiles = mapGrid.flatMap((row, j) => row.flatMap((tile, i) => tile === 4 ? [[i, j]] : []))
                const [x, z] = tiles[Math.floor(tiles.length / 2)]
                window.__tlbView(x * 16, 4, z * 16, -85, 65, 48)
            })
            if (view === 'bank') await page.evaluate(() => {
                // 中心に近い草地と川の境界を水面側から見る。視界外の減光はこの接写だけ解除。
                const { mapGrid } = window.__tlbStore
                const mid = Math.floor(mapGrid.length / 2)
                let bank, best = Infinity
                for (let y = 1; y < mapGrid.length - 1; y++) for (let x = 1; x < mapGrid.length - 1; x++) {
                    const distance = (x - mid) ** 2 + (y - mid) ** 2
                    if (distance >= best || mapGrid[y][x] !== 1) continue
                    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        if (mapGrid[y + dy][x + dx] !== 0) continue
                        best = distance
                        bank = [(x + .5 * dx) * 16, 2, (y + .5 * dy) * 16, -52 * dx + 76 * dy, 39, -52 * dy - 76 * dx]
                        break
                    }
                }
                if (!bank) throw new Error('No river bank in this map')
                window.__tlbStore.revealEnemies = true
                window.__tlbView(...bank)
            })
            if (formation) {
                await page.evaluate(view => window.formationView(view), view)
                if (guard === '1' && quality !== 'low' && (view === 'formation' || view === 'zoom-in')) {
                    await page.waitForFunction(() => window.__tlbRenderStats().army.unitLods[0] > 0)
                }
            }
            if (process.env.GC === '1') await page.requestGC()
            await wait(30)
            const result = await page.evaluate(async ({ count, replay, melee, stationary }) => {
                const store = window.__tlbStore
                // Leave terrain and camp pennants running while the test formation holds its pose.
                if (melee) window.runMelee = !stationary
                if (replay) store.update = () => window.__tick(1 / 60)
                let shadowFrames = 0
                window.__tlbProfile.start()
                for (let i = 0; i < count; i++) {
                    await new Promise(requestAnimationFrame)
                    if (window.__tlbRenderStats().shadowUpdated) shadowFrames++
                }
                if (melee) window.runMelee = false
                if (replay) store.update = () => {}
                const { quality, shadowSize, pixelRatio, detailScale, shadowUpdated, army } = window.__tlbRenderStats()
                const battle = store.battle
                return { ...window.__tlbProfile.stop(), quality, shadowSize, pixelRatio, detailScale, shadowUpdated, shadowFrames, army,
                    battleTime: battle.time, fighting: battle.soldiers.filter(s => s.state === 'fight').length,
                    arrows: battle.arrows.length }
            }, { count: frames, replay: !!checkpoints, melee, stationary: view === 'melee-idle' })
            if (result.quality !== quality) throw new Error('Requested quality was not applied')
            if (checkShadows) {
                const { checkOverviewShadows } = await import('./check-overview-shadows.mjs')
                result.shadowComparison = await checkOverviewShadows(page)
            }
            // Measure actual instance uploads after timing, without instrumenting the benchmark itself.
            if (checkUploads) {
                result.uploads = await page.evaluate(async () => {
                    const gl = window.gameRenderer.getContext()
                    const army = window.scenes.find(s => s.getObjectByName('army')).getObjectByName('army')
                    const original = gl.bufferSubData
                    let bytes = 0, calls = 0
                    const arrays = new Set()
                    gl.bufferSubData = function (...args) {
                        const [target, , source, offset = 0, length] = args
                        if (target === gl.ARRAY_BUFFER && arrays.has(source)) {
                            calls++
                            bytes += (length || source.length - offset) * source.BYTES_PER_ELEMENT
                        }
                        return original.apply(this, args)
                    }
                    const frames = 30
                    try {
                        for (let i = 0; i < frames; i++) {
                            arrays.clear()
                            for (const mesh of army.children) {
                                const g = mesh.geometry
                                if (!g?.hasAttribute('guardRoot')) continue
                                arrays.add(g.getAttribute('guardRoot').array)
                                arrays.add(g.getAttribute('guardPose').array)
                            }
                            await new Promise(requestAnimationFrame)
                        }
                    } finally {
                        gl.bufferSubData = original
                    }
                    if (!calls) throw new Error('No troop instance uploads observed')
                    return { frames, calls, bytes, bytesPerFrame: bytes / frames }
                })
            }
            if (massFog) {
                const hidden = await page.evaluate(() => window.__tlbStore.battle.soldiers
                    .filter(s => s.owner === 'cpu' && s.spottedUntil < 0).length)
                if (result.army.culledSoldiers < hidden) throw new Error('Hidden enemies entered a draw batch')
            }
            if (formation) {
                if (melee) {
                    if (result.fighting !== (view === 'melee-rest' ? 0 : meleeCount)) throw new Error('Melee count changed')
                    if (view === 'melee-all') {
                        if (result.army.renderedSoldiers - result.army.shadowOnlySoldiers !== meleeCount)
                            throw new Error('Not all melee troops are on screen')
                    } else if (!result.army.shadowSoldiers || !result.army.unitLods[2]) throw new Error('Missing troops or shadows')
                }
                if (view === 'zoom-far' && result.army.unitLods[4] !== 70) throw new Error('Missing distant guards')
                if (result.army.unitLods.reduce((a, b) => a + b, 0) !== result.army.renderedSoldiers) throw new Error('Lost a soldier')
                if ((guard === '0' || quality === 'low') && (result.army.unitLods[0] || result.army.unitLods[1])) throw new Error('Unexpected guards')
            }
            if (melee && view !== 'melee-all' && view !== 'melee-idle' && view !== 'melee-rest' && process.env.CHECK_COVERAGE === '1') {
                const { checkMeleeCoverage } = await import('./check-melee-coverage.mjs')
                const coverage = await checkMeleeCoverage(page)
                console.error(view, coverage)
                if (!coverage.restored || coverage.restored !== result.army.shadowOnlySoldiers || coverage.different)
                    throw new Error('Melee colour pass differs from the full batch')
            }
            console.log(JSON.stringify({ guard, mixed, map, mode, time, view, playing, checkpoint: summary, ...result }))
            if (output) await page.screenshot({ path: `${output}/${scenario}-${view}.png` })
            if (view === 'bank') await page.evaluate(() => { window.__tlbStore.revealEnemies = false })
        }
        if (formation || checkpoints || mass) await page.evaluate(() => {
            window.__tlbStore.update = window.__tick
            delete window.runMelee
            delete window.__tick
            window.__tlbStore.revealEnemies = false
        })
        if (forts) await page.evaluate(() => { window.__tlbStore.revealEnemies = false })
    }
    if (errors.length) process.exitCode = 1
} finally {
    await browser.close()
}
