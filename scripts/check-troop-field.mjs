// Run against npm run dev on port 8100. Only the Playwright page is modified.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)('playwright')
const output = process.env.SCREENSHOTS ?? '/tmp/tlb-troop-field'
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-precise-memory-info'] })
const errors = []
const log = (event, data) => console.log(JSON.stringify({ event, ...data }))
const wait = (page, n = 10) =>
    page.evaluate(async (frames) => {
        for (let i = 0; i < frames; i++) await new Promise(requestAnimationFrame)
    }, n)
const shot = (page, name) => page.screenshot({ path: output + '/' + name + '.jpg', quality: 90 })

async function open(quality) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (m.type() === 'error' && /shader|webgl/i.test(m.text())) errors.push(m.text())
    })
    await page.addInitScript((level) => {
        localStorage.setItem('tlb.graphics.quality', level)
        window.__THREE_DEVTOOLS__ = new EventTarget()
        window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
            if (detail.isScene && !window.army) (window.scenes ??= []).push(detail)
            if (detail.isWebGLRenderer) window.renderer = detail
        })
    }, quality)
    await page.goto(process.env.TLB_URL ?? 'http://localhost:8100/', { timeout: 120000 })
    await page.waitForFunction(() => window.__tlbView && window.__tlbStore && window.renderer, null, { timeout: 120000 })
    await page.evaluate(() => {
        window.army = window.scenes.find((scene) => scene.getObjectByName('army')).getObjectByName('army')
        delete window.scenes
        window.countMeshes = (predicate) =>
            window.army.children.filter((o) => o.visible && predicate(o)).reduce((n, o) => n + o.count, 0)
        window.start = (map, time) => {
            const store = window.__tlbStore
            store.startGame('1', 'field', map, false, time, 'clear')
            store.update = () => {}
            store.revealEnemies = true
        }
    })
    return page
}

// A fixed gait distance lets us compare the same 14 IDs between light levels
// and verify their packed appearance, pose and heading through the zoom cycle.
let reference
const maps = ['standard', 'meadow', 'forest', 'snowfield', 'greatRiver', 'marsh', 'desert', 'wasteland', 'demonland']
async function lineup(quality, mapsToCheck = ['standard'], times = ['noon', 'midnight']) {
    const page = await open(quality)
    await page.evaluate(() => {
        const canvas = window.renderer.domElement
        canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647'
        document.body.append(canvas)
    })
    for (const map of mapsToCheck) for (const time of times) {
        await page.evaluate(({ map, time }) => {
            window.start(map, time)
            const battle = window.__tlbStore.battle
            const home = battle.homes.player
            const x = home.x + home.front * 410,
                z = home.y + 210
            const types = ['engineer', 'archer', 'cavalry', 'infantry', 'pikeman', 'supply', 'scout']
            const base = battle.soldiers[0]
            battle.soldiers = Array.from({ length: 14 }, (_, i) => ({
                ...base,
                type: types[i % 7],
                owner: i < 7 ? 'player' : 'cpu',
                id: 100000 + i,
                x: x + ((i % 7) - 3) * (i < 7 ? 7 : 8),
                y: z + (i < 7 ? 11 : -11),
                heading: 0.18,
                state: 'advance',
                moving: true,
                vx: 0,
                vy: 6,
                gait: 1.3,
                arrows: 20,
                swing: 0,
                aim: 0,
            }))
            window.center = [x, z]
        }, { map, time })
        await wait(page)
        const y = await page.evaluate(() => {
            const body = window.army.children.find((o) => o.visible && o.geometry.name.startsWith('guard'))
            return body.geometry.getAttribute('guardRoot').getY(0)
        })
        let originalContact
        for (const view of ['close', 'middle', 'far', 'return']) {
            await page.evaluate(
                ({ view, y }) => {
                    const [x, z] = window.center
                    const offset = view === 'far' ? [340, 590] : view === 'middle' ? [120, 210] : [30, 40]
                    window.__tlbView(x, y + 4, z, 0, ...offset)
                },
                { view, y },
            )
            if ((view === 'close' || view === 'return') && quality !== 'low')
                await page.waitForFunction(() =>
                    window.army.children.some((o) => o.visible && ['guard', 'guard:medium'].includes(o.geometry.name)),
                )
            await wait(page, mapsToCheck.length > 1 ? 6 : 30)
            const { poses, corrected, ...stats } = await page.evaluate(() => {
                const stats = window.__tlbRenderStats()
                const poses = [], corrected = []
                for (const mesh of window.army.children) {
                    const g = mesh.geometry,
                        a = g.getAttribute('guardPose')
                    if (!mesh.visible || !a) continue
                    // Terrain corrections occupy temporary texture rows. Compare the
                    // original gait frame across distances and the full corrected
                    // bone matrices on returning to the same close-up.
                    const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' }
                    mesh.material.onBeforeCompile(shader)
                    const texture = shader.uniforms.guardBones.value
                    const sources = texture.userData.contactSources
                    const first = texture.image.height - sources.length
                    const stride = texture.image.width * 4
                    for (let i = 0; i < g.instanceCount; i++) {
                        const name = g.name.split(':')[0], row = g.getAttribute('guardRoot').getW(i)
                        if (row >= first) {
                            corrected.push([name, ...texture.image.data.subarray(row * stride, (row + 1) * stride)])
                        }
                        poses.push([name, row < first ? row : sources[row - first], Math.floor(a.getY(i) / 2048), a.getW(i)])
                    }
                }
                return {
                    poses: poses.sort(),
                    corrected: corrected.sort(),
                    quality: stats.quality,
                    minutes: window.__tlbStore.dayTime,
                    lods: stats.army.unitLods,
                    shadows: stats.army.shadowSoldiers,
                    shadowSize: stats.shadowSize,
                    width: window.renderer.domElement.width,
                }
            })
            log('lineup', { map, time, view, ...stats, poses })
            assert.equal(stats.quality, quality)
            assert.equal(stats.width, { low: 1280, standard: 1600, high: 2240 }[quality])
            assert.equal(stats.shadowSize, { low: 1024, standard: 2048, high: 4096 }[quality])
            assert.equal(stats.minutes, time === 'noon' ? 720 : 0)
            assert.equal(new Set(poses.map((p) => p[0])).size, 14)
            assert.equal(
                stats.lods.reduce((a, b) => a + b),
                14,
            )
            if (view === 'middle') assert.equal(stats.lods[3], 14)
            else if (view === 'far') assert.equal(stats.lods[4], 14)
            else {
                const close = stats.lods[0] + stats.lods[1]
                assert.ok(stats.lods[0] <= 2 && close <= 12)
                assert.equal(close > 0, quality !== 'low')
            }
            if (view === 'close') originalContact = corrected
            if (view === 'return') assert.deepEqual(corrected, originalContact)
            if (view === 'middle' || view === 'far') assert.equal(corrected.length, 0)
            reference ??= poses
            assert.deepEqual(poses, reference)
            if (view !== 'return') await shot(page, [map === 'standard' ? quality : map, time, view].join('-'))
        }
        if (quality === 'standard' && time === 'noon') {
            // Freeze simulation and exercise the real death animation for each rig.
            const { original: fallen, impacts } = await page.evaluate(async () => {
                const battle = window.__tlbStore.battle
                const read = async (time) => {
                    battle.time = time
                    for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
                    return window.army.children
                        .filter((o) => o.visible && o.geometry.hasAttribute('guardPose'))
                        .map((o) => ({
                            name: o.geometry.name.split(':')[0],
                            pose: o.geometry.getAttribute('guardRoot').getW(0),
                            y: o.geometry.getAttribute('guardRoot').getY(0),
                        }))
                        .sort((a, b) => a.name.localeCompare(b.name))
                }
                for (const s of battle.soldiers) {
                    s.state = 'dead'
                    s.deathTime = 0
                }
                const original = [await read(0), await read(1.5), await read(6)]
                const impacts = []
                for (const [front, side] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    for (const s of battle.soldiers) s.impact = { time: 0, front, side, shield: false }
                    impacts.push([await read(1.5), await read(4.5)])
                }
                return { original, impacts }
            })
            for (const group of fallen) assert.equal(group.length, 14)
            for (const [i, first] of fallen[0].entries()) {
                const end = fallen[1][i],
                    sink = fallen[2][i]
                assert.equal(first.name, end.name)
                assert.equal(end.name, sink.name)
                assert.equal(end.pose - first.pose, first.name === 'guard' ? 75 : 83)
                assert.equal(sink.pose, end.pose)
                assert.ok(Math.abs(end.y - sink.y - 2.2) < 0.001)
            }
            for (const [end, held] of impacts) {
                assert.equal(end.length, 14)
                assert.deepEqual(end, held)
            }
            for (const [i, first] of fallen[0].entries()) {
                const variants = new Set(impacts.map(([end]) => end[i].pose))
                assert.equal(variants.size, 4, first.name)
            }
            log('fall', { models: fallen[0].length, directions: impacts.length })
        }
    }
    await page.close()
}

// Exercise real flag clicks and fog on a seed with the two armies still far apart.
async function interactions() {
    const page = await open('standard')
    const flags = () =>
        page.evaluate(() => ({
            soldiers: window.__tlbRenderStats().army.renderedSoldiers,
            enemyFlags: window.countMeshes((o) => o.geometry.name.startsWith('monster-banner:')),
            friendlyFlags: window.countMeshes((o) => o.geometry.name.startsWith('banner:')),
            rings: window.countMeshes((o) => o.geometry.type === 'RingGeometry'),
            enemyLabels: document.querySelectorAll('.world-label.cpu:is([data-company],[data-squad]):not([hidden])').length,
            selected: document.querySelectorAll('.world-label.is-selected:not([hidden])').length,
        }))
    await page.evaluate(() => {
        window.start('standard', 'noon')
        const store = window.__tlbStore
        store.orderArmy('charge')
        for (let i = 0; i < 60; i++) store.step(0.05)
        store.refresh()
    })
    await wait(page, 30)
    const shown = await flags()
    log('visible', shown)
    assert.ok(shown.enemyFlags > 0 && shown.friendlyFlags > 0 && shown.enemyLabels > 0)
    await page.keyboard.press('v')
    await wait(page)
    const fog = await flags()
    log('fog', fog)
    assert.equal(fog.enemyLabels + fog.enemyFlags + fog.rings, 0)
    assert.ok(fog.soldiers < shown.soldiers && fog.friendlyFlags === shown.friendlyFlags)
    const point = await page.evaluate(() => {
        for (const label of document.querySelectorAll(
            'button.world-label.player:is([data-squad],[data-company]):not([hidden])',
        )) {
            const rect = label.getBoundingClientRect()
            const x = rect.x + rect.width / 2,
                y = rect.y + rect.height / 2
            if (label.contains(document.elementFromPoint(x, y))) return { x, y }
        }
    })
    assert.ok(point, 'no accessible player flag')
    await page.mouse.click(point.x, point.y)
    await wait(page)
    const selected = await flags()
    log('selection', selected)
    assert.ok(selected.selected > 0 && selected.rings > 0)
    await shot(page, 'selection')
    await page.keyboard.press('v')
    await wait(page)
    assert.equal((await flags()).enemyFlags, shown.enemyFlags)

    // Wait for a simulated archer to fire and match the projectile and trail batches.
    const volley = await page.evaluate(async () => {
        const s = window.__tlbStore,
            b = s.battle
        for (let i = 0; i < 12000 && s.status === 'playing'; i++) {
            s.step(0.05)
            const shot = b.arrows.find(
                (a) =>
                    a.fromZ === 5.2 &&
                    a.time <= 0.051 &&
                    b.soldiers.some(
                        (u) =>
                            u.type === 'archer' &&
                            u.owner === a.owner &&
                            u.swing > 0.6 &&
                            Math.hypot(u.x - a.fromX, u.y - a.fromY) < 3,
                    ),
            )
            if (shot) {
                s.refresh()
                return { time: b.time, arrows: b.arrows.length }
            }
            if (i % 200 === 0) await new Promise(requestAnimationFrame)
        }
    })
    assert.ok(volley, 'no archer volley')
    await wait(page)
    const arrows = await page.evaluate(() => ({
        flying: window.countMeshes((o) => o.castShadow && o.geometry.name.startsWith('arrow:')),
        trails: window.countMeshes((o) => o.renderOrder === 4),
    }))
    log('volley', { ...volley, ...arrows })
    assert.equal(arrows.flying, volley.arrows)
    assert.equal(arrows.trails, volley.arrows)

    await restartBattle(page)
    const restart = await flags()
    log('restart', restart)
    assert.equal(restart.selected + restart.rings, 0)
    assert.ok(restart.soldiers > 0 && restart.friendlyFlags > 0)
    await page.close()
}

async function restartBattle(page, steps = 60) {
    // Trigger the end screen in this disposable page; use the real restart button.
    await page.evaluate(() => {
        const store = window.__tlbStore
        window.previousBattle = new WeakRef(store.battle)
        store.status = 'gameover'
        store.winner = 'player'
        store.isGameOver = true
    })
    await page.getByRole('button', { name: 'Restart', exact: true }).click()
    await page.waitForFunction(
        () => window.__tlbStore.battle !== window.previousBattle.deref() && window.__tlbStore.status === 'playing',
    )
    await page.evaluate((steps) => {
        const store = window.__tlbStore
        for (let i = 0; i < steps; i++) store.step(0.05)
        store.refresh()
    }, steps)
    await wait(page, 30)
}

// Take memory samples on the same page after warming the same views in both maps.
async function rematches() {
    const page = await open('standard')
    const session = await page.context().newCDPSession(page)
    const snapshots = []
    const restarts = Number(process.env.RESTARTS ?? 4)
    assert.ok(Number.isInteger(restarts) && restarts >= 4)
    const maps = ['standard', 'forest', 'standard', 'forest', 'standard', 'forest', 'standard']
    for (const map of [...maps, ...Array(restarts).fill('restart')]) {
        await page.evaluate(() => {
            window.previousGroups = window.army.parent.children.filter((o) => o.isGroup).map((o) => new WeakRef(o))
        })
        if (map === 'restart') {
            await restartBattle(page, 0)
        } else {
            await page.evaluate((map) => {
                const previous = window.__tlbStore.battle
                window.previousBattle = previous ? new WeakRef(previous) : undefined
                window.start(map, 'noon')
            }, map)
            await wait(page, 30)
        }
        await page.requestGC()
        await wait(page, 3)
        await page.requestGC()
        const data = await page.evaluate(() => ({
            ...window.renderer.info.memory,
            programs: window.renderer.info.programs.length,
            heap: performance.memory.usedJSHeapSize,
            released: !window.previousBattle?.deref(),
            detachedGroups: window.previousGroups.filter((ref) => ref.deref()?.parent === null).length,
            units: window.__tlbRenderStats().army.renderedSoldiers,
            labels: document.querySelectorAll('.world-label').length,
        }))
        const { usedSize, backingStorageSize } = await session.send('Runtime.getHeapUsage')
        Object.assign(data, { usedSize, backingStorageSize })
        snapshots.push({ map, ...data })
        log('rematch', { map, ...data })
    }
    for (const sample of snapshots) {
        assert.ok(sample.released, 'Previous battle retained at ' + sample.map)
        assert.equal(sample.detachedGroups, 0, 'Detached scene groups retained at ' + sample.map)
    }
    for (const map of ['standard', 'forest', 'restart']) {
        const samples = snapshots.filter((s) => s.map === map).slice(1)
        for (const key of ['units', 'labels', 'textures', 'geometries', 'programs']) {
            assert.equal(new Set(samples.map((s) => s[key])).size, 1, map + ' ' + key)
        }
    }
    await page.close()
}

try {
    const checks = {
        maps: async () => {
            await lineup('standard', maps, ['noon'])
        },
        interactions,
        rematches,
        standard: () => lineup('standard'),
        low: () => lineup('low'),
        high: () => lineup('high'),
    }
    const args = process.argv.slice(2)
    for (const name of args.length ? args : Object.keys(checks).filter((key) => key !== 'maps')) {
        assert.ok(Object.hasOwn(checks, name), 'Unknown field test: ' + name)
        await checks[name]()
    }
    assert.deepEqual(errors, [])
} finally {
    await browser.close()
}
