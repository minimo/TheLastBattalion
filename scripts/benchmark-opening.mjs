// Run against the dev server on port 8100. Each sample starts in a fresh browser context.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    for (let run = 1; run <= 3; run++) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
        const errors = []
        page.on('pageerror', (error) => errors.push(error.message))
        page.on('console', (m) => {
            if (m.type() === 'error' && /WebGL|shader/i.test(m.text())) errors.push(m.text())
        })
        await page.goto('http://localhost:8100/')
        await page.waitForFunction(() => window.__tlbProfile && window.__tlbStore, null, { timeout: 60000 })
        const report = await page.evaluate(async () => {
            const store = window.__tlbStore
            const raf = () => new Promise(requestAnimationFrame)
            const report = { readyMs: performance.now(), titleBattle: !!store.battle }
            window.__tlbPrepareTerrain?.()
            window.__tlbProfile.start()
            for (let i = 0; i < 6; i++) await raf()
            report.titleFrames = window.__tlbProfile.stop({ frames: true }).frames.length
            for (const phase of ['deploy', 'play', 'rematch']) {
                window.__tlbProfile.start()
                const start = performance.now()
                if (phase === 'play') {
                    store.beginBattle(store.plans.field)
                    store.orderArmy('charge')
                } else {
                    store.startGame('1', 'field', 'standard', phase === 'deploy', 'noon', 'clear')
                }
                const actionMs = performance.now() - start
                await raf()
                await raf()
                const twoFramesMs = performance.now() - start
                for (let i = 2; i < 40; i++) await raf()
                const { frames, programs } = window.__tlbProfile.stop({ frames: true })
                const [first, ...rest] = frames
                if (frames.length !== 40 || !first.drawCalls || !first.triangles) throw Error('Missing frames in ' + phase)
                report[phase] = {
                    actionMs, twoFramesMs, first, programs,
                    worstLaterRenderMs: Math.max(...rest.map((f) => f.cpuMs - f.simulationMs)),
                    worstLaterIntervalMs: Math.max(...rest.map((f) => f.nextFrameMs)),
                }
            }
            report.terrainSource = window.__tlbRenderStats().terrainSource
            store.backToTitle()
            await raf()
            window.__tlbProfile.start()
            await raf()
            await raf()
            report.returnFrames = window.__tlbProfile.stop({ frames: true }).frames.length
            store.startGame('1', 'siege', 'demonland', true, 'noon', 'clear')
            await raf()
            await raf()
            if (store.status !== 'deploying' || !window.__tlbRenderStats().army.renderedSoldiers ||
                !document.querySelector('.world-labels:not([hidden]) .fort-label')) throw Error('Failed to re-enter deployment')
            return report
        })
        await page.close()
        assert.deepEqual(errors, [])
        assert.equal(report.titleBattle, false)
        assert.equal(report.titleFrames, 0)
        assert.equal(report.returnFrames, 0)
        console.log(JSON.stringify({ run, ...report }, (_, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v))
    }
} finally {
    await browser.close()
}
