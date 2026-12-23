// Real game, Playwright-only camera and time control. Run with the dev server on 8100.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)('playwright')
const output = process.env.SCREENSHOTS ?? '/tmp/tlb-u4'
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
    const requests = [],
        errors = []
    page.on('request', (request) => {
        if (request.url().includes('/assets/units/guard/')) requests.push(request.url())
    })
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
        if (m.type() === 'error' && /webgl|shader/i.test(m.text())) errors.push(m.text())
    })
    await page.addInitScript(() => {
        window.scenes = []
        window.__THREE_DEVTOOLS__ = new EventTarget()
        window.__THREE_DEVTOOLS__.addEventListener('observe', ({ detail }) => {
            if (detail.isScene) window.scenes.push(detail)
            if (detail.isWebGLRenderer) window.gameRenderer = detail
        })
    })
    await page.goto('http://localhost:8100/')
    await page.waitForFunction(() => window.__tlbView && window.__tlbStore)
    await page.evaluate(() => {
        const canvas = window.gameRenderer.domElement
        canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647'
        document.body.append(canvas)
        window.waitFrames = async (count = 8) => {
            for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
        }
        window.start = async (map) => {
            const store = window.__tlbStore
            store.startGame('1', 'field', map, false, 'noon', 'clear')
            store.update = () => {}
            store.orderArmy('charge')
            for (let i = 0; i < 60; i++) store.step(0.05)
            store.refresh()
            await window.waitFrames()
        }
        window.frameFront = async () => {
            const army = window.scenes.find((s) => s.getObjectByName('army')).getObjectByName('army')
            const bodies = army.children.filter((o) => o.visible && o.geometry.name.startsWith('guard'))
            const front = window.__tlbStore.battle.homes.player.front
            let best = -Infinity
            for (const body of bodies)
                for (let i = 0; i < body.geometry.instanceCount; i++) {
                    const a = body.geometry.attributes.guardRoot,
                        x = a.getX(i),
                        z = a.getZ(i)
                    if (x * front <= best) continue
                    best = x * front
                    window.focusPoint = [x, a.getY(i) + 3.5, z]
                }
            if (!Number.isFinite(best)) throw Error('Expected visible infantry in the overview')
            window.__tlbView(...window.focusPoint, 26 * front, 12, -15)
            await window.waitFrames()
        }
        return window.start('standard')
    })
    assert.deepEqual(requests, [])
    for (const [i, map] of ['standard', 'forest', 'standard', 'forest', 'standard'].entries()) {
        if (i) {
            await page.evaluate(async (map) => {
                window.__tlbView(...window.focusPoint, 0, 560, 350)
                await window.start(map)
            }, map)
        }
        await page.evaluate(() => window.frameFront())
        await page.waitForFunction(() => {
            const {detailedGuards,mediumGuards}=window.__tlbRenderStats().army
            return detailedGuards+mediumGuards>0
        })
        await page.evaluate(() => window.waitFrames(20))
        await page.requestGC()
        const stats = await page.evaluate(() => ({
            ...window.gameRenderer.info.memory,
            programs: window.gameRenderer.info.programs.length,
            heap: performance.memory?.usedJSHeapSize,
            ...window.__tlbRenderStats().army,
        }))
        console.log(map, JSON.stringify(stats))
        if (i === 0) await page.screenshot({ path: output + '/march.png' })
    }
    assert.equal(requests.length, 4)
    // Trigger attack, hit and fall on known visible soldiers, checking the depth and
    // colour draws through the same batch rather than injecting a separate model.
    const events = await page.evaluate(async () => {
        const battle = window.__tlbStore.battle
        const army = window.scenes.find((s) => s.getObjectByName('army')).getObjectByName('army')
        // The two closest slots may belong to cavalry.
        const guard = army.children.find((o) => o.visible && ['guard','guard:medium'].includes(o.geometry.name))
        const x = guard.geometry.attributes.guardRoot.getX(0),
            z = guard.geometry.attributes.guardRoot.getZ(0)
        const soldier = battle.soldiers.find((s) => Math.abs(s.x - x) < 0.01 && Math.abs(s.y - z) < 0.01)
        const poses = []
        // Terrain correction redirects nearby soldiers to temporary rows.
        // Resolve the original clip address just as in check-troop-field.
        const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' }
        guard.material.onBeforeCompile(shader)
        const texture = shader.uniforms.guardBones.value
        const sources = texture.userData.contactSources
        const first = texture.image.height - sources.length
        const frame = async () => {
            await window.waitFrames(3)
            const row = guard.geometry.attributes.guardRoot.getW(0)
            poses.push(row < first ? row : sources[row - first])
        }
        soldier.state = 'fight'
        soldier.moving = false
        soldier.swing = 0.45
        await frame()
        soldier.swing = 0
        soldier.attackTimer = 1
        soldier.hp--
        await frame()
        soldier.state = 'dead'
        soldier.deathTime = battle.time
        await frame()
        battle.time += 1.3
        await frame()
        return poses
    })
    assert.deepEqual(events,[256,348,382,457])
    console.log('Strike, hit, fall start/end', events)
    await page.screenshot({ path: output + '/fall.png' })
    assert.deepEqual(errors, [])
} finally {
    await browser.close()
}
