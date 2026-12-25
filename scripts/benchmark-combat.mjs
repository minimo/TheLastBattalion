// Continuous, fixed-step combat with real AI. Run against the dev server on port 8100.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const mass = process.argv.includes('--mass')
// --frames includes per-frame timings in each JSON window.
const frames = process.argv.includes('--frames')
// Alternate paths in 7.5-second blocks without changing the 30-second camera schedule.
const compare = process.argv.includes('--compare-trees')
const map = process.env.MAP ?? 'standard'
assert.ok(['standard', 'forest'].includes(map))
assert.ok(!compare || !mass)
const seconds = Number(process.env.SECONDS_GAME ?? (compare ? 210 : 600))
assert.ok(Number.isInteger(seconds) && seconds >= 30 && seconds % 30 === 0)
const quality = process.env.QUALITY ?? 'standard'
assert.ok(['low', 'standard', 'high'].includes(quality))
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript((q) => localStorage.setItem('tlb.graphics.quality', q), quality)
    await page.goto(process.env.TLB_URL ?? 'http://localhost:8100/', { timeout: 120000 })
    await page.waitForFunction(() => window.__tlbProfile && window.__tlbStore)
    page.on('console', (m) => {
        if (m.type() === 'error' && /WebGL|shader/i.test(m.text())) errors.push(m.text())
    })
    console.error('Chrome', browser.version())
    await page.evaluate(
        async ({ mass, map }) => {
            const store = window.__tlbStore
            store.startGame('1', 'field', map, false, 'noon', 'clear')
            window.advanceBattle = store.update
            store.update = () => {}
            store.setGameSpeed(1)
            store.revealEnemies = true
            if (mass) {
                // Use the game's own registry, hit points, targeting and collision grid.
                // Exceed the recruitment cap in this disposable page only.
                const url = performance
                    .getEntriesByType('resource')
                    .find((r) => new URL(r.name).pathname.endsWith('/game/battle.ts'))
                if (!url) throw Error('Missing battle module on development server')
                const { spawnSoldier, orderArmy } = await import(url.name)
                const battle = store.battle
                const home = battle.homes.player
                const x = home.x + home.front * 410,
                    z = home.y + 210
                for (const owner of ['player', 'cpu']) {
                    const ranks = battle.soldiers.filter((s) => s.owner === owner)
                    const squads = battle.squads.filter(
                        (s) => s.owner === owner && ['infantry', 'pikeman', 'cavalry'].includes(s.type),
                    )
                    while (ranks.length < 5000) {
                        const squad = squads[ranks.length % squads.length]
                        ranks.push(spawnSoldier(battle, squad, x, z))
                        squad.size = squad.count
                    }
                    ranks.forEach((s, i) => {
                        s.x = x + ((i % 100) - 49.5) * 4.5
                        s.y = z + (Math.floor(i / 100) * 2 + Number(owner === 'cpu') - 49.5) * 5.5
                        s.heading = owner === 'cpu' ? Math.PI : 0
                    })
                }
                battle.hash.rebuild(battle.soldiers)
                orderArmy(battle, 'cpu', 'charge')
                window.__tlbView(x, 14, z, 0, 900, 140)
            }
            store.orderArmy('charge')
            for (let i = 0; i < 30; i++) await new Promise(requestAnimationFrame)
        },
        { mass, map },
    )
    const windowSize = mass ? 180 : compare ? 150 : 600,
        dt = 0.05,
        total = mass ? windowSize : seconds / dt
    for (let from = 0; from < total; from += windowSize) {
        const result = await page.evaluate(
            async ({ windowSize, dt, from, compare, frames }) => {
                const store = window.__tlbStore,
                    battle = store.battle
                if (!store.commander || store.status !== 'playing') throw Error('CPU commander or active battle missing')
                const start = battle.time
                const initial = battle.soldiers.length
                const initialArmy = window.__tlbRenderStats().army
                const visible = initialArmy.renderedSoldiers - initialArmy.shadowOnlySoldiers
                const focus = new Map()
                for (const s of battle.soldiers)
                    if (s.state === 'fight' && s.type !== 'archer') {
                        const key = Math.floor(s.x / 192) + ',' + Math.floor(s.y / 192)
                        const cell = focus.get(key) ?? { x: 0, z: 0, count: 0 }
                        cell.x += s.x
                        cell.z += s.y
                        cell.count++
                        focus.set(key, cell)
                    }
                const cell = [...focus.values()].sort((a, b) => b.count - a.count)[0]
                const merge = !compare || [false, true, true, false, true, false, false, true][(from / windowSize) % 8]
                if (compare) window.__tlbTreeOverview(merge)
                if (cell && from % 600 === 0) window.__tlbView(cell.x / cell.count, 14, cell.z / cell.count, -138, 186, 213)
                let ticks = 0,
                    shadowFrames = 0,
                    peakFight = 0
                store.update = () => {
                    if (ticks < windowSize) {
                        window.advanceBattle(dt / store.timeScale)
                        ticks++
                        if (ticks % 60 === 0)
                            peakFight = Math.max(peakFight, battle.soldiers.filter((s) => s.state === 'fight').length)
                    }
                }
                window.__tlbProfile.start()
                for (let i = 0; i < windowSize; i++) {
                    await new Promise(requestAnimationFrame)
                    if (window.__tlbRenderStats().shadowUpdated) shadowFrames++
                }
                store.update = () => {}
                const timing = window.__tlbProfile.stop({ frames })
                const { army, quality } = window.__tlbRenderStats()
                return {
                    merge,
                    initial,
                    visible,
                    start,
                    end: battle.time,
                    ticks,
                    quality,
                    shadowFrames,
                    peakFight,
                    soldiers: battle.soldiers.length,
                    fighting: battle.soldiers.filter((s) => s.state === 'fight').length,
                    arrows: battle.arrows.length,
                    killed: { ...battle.killed },
                    army,
                    ...timing,
                }
            },
            { windowSize, dt, from, compare, frames },
        )
        if (mass) {
            assert.equal(result.initial, 10000)
            assert.equal(result.visible, 10000)
            assert.ok(result.peakFight > 0 && result.killed.cpu + result.killed.player > 0)
        }
        assert.equal(result.quality, quality)
        if (frames) {
            assert.equal(result.frames.length, windowSize)
            assert.equal(result.frames.at(-1).nextFrameMs, null)
        }
        assert.equal(result.ticks, windowSize)
        assert.equal(result.cpuMs.count, windowSize)
        assert.ok(Math.abs(result.end - (from + windowSize) * dt) < 1e-5, 'Battle ended at ' + result.end)
        assert.deepEqual(errors, [])
        console.log(JSON.stringify({ map, ...result }))
    }
} finally {
    await browser.close()
}
