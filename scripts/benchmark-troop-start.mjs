// Isolate the first synchronous mesh preparation from scene loading and GPU work.
// Use a fresh page each run so no procedural templates survive between trials.
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const { chromium } = createRequire(import.meta.url)('playwright')
const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            import * as T from 'three'
            import { createTroopRenderer } from './app/render/three/troopRenderer'
            import { createArmyVisibility } from './app/render/three/armyVisibility'
            import { troops } from './app/render/three/troopRig'
            window.studio = { T, createTroopRenderer, createArmyVisibility, troops }
        `,
    },
    bundle: true,
    write: false,
    format: 'iife',
})

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    for (let run = 1; run <= 5; run++) {
        const page = await browser.newPage()
        await page.addScriptTag({ content: bundle.outputFiles[0].text })
        const results = await page.evaluate(async () => {
            const { T, createTroopRenderer, createArmyVisibility, troops } = window.studio
            const group = new T.Group()
            const renderer = createTroopRenderer(group)
            const visibility = createArmyVisibility()
            const camera = new T.PerspectiveCamera(50, 16 / 9, 1, 5000)
            const view = { camera, light: new T.DirectionalLight(), viewportHeight: 800, guardDetail: true }
            const soldiers = troops.map(({ owner, type }, i) => ({
                id: i + 1,
                x: 0,
                y: 0,
                heading: 0,
                owner,
                type,
                hp: 100,
                state: 'hold',
                moving: false,
                vx: 0,
                vy: 0,
                aim: 0,
                gait: 0,
                swing: 0,
                arrows: 5,
            }))
            const height = () => 0
            const radius = (s) => troops[s.id - 1].radius
            const rows = []
            for (const distance of [1500, 210, 25, 1500, 210, 25]) {
                camera.position.set(0, 5, distance)
                camera.lookAt(0, 5, 0)
                const start = performance.now()
                visibility.prepare(soldiers, height, 1, radius, view)
                renderer.select(soldiers, visibility, view)
                const lods = [0, 0, 0, 0, 0]
                for (const s of soldiers) lods[renderer.write(s, 0.025, 1, height, visibility, false)]++
                renderer.finish()
                const elapsed = performance.now() - start
                // Allow the same number of idle opportunities before zooming on every run.
                if (!rows.length) for (let i = 0; i < 48; i++) await new Promise(requestAnimationFrame)
                const arrays = new Set()
                for (const mesh of group.children) {
                    if (!mesh.visible) continue
                    arrays.add(mesh.geometry.index.array)
                    for (const [name, attr] of Object.entries(mesh.geometry.attributes)) {
                        if (name !== 'guardRoot' && name !== 'guardPose') arrays.add(attr.array)
                    }
                }
                const bytes = [...arrays].reduce((n, a) => n + a.byteLength, 0)
                rows.push({ distance, elapsed, lods, bytes })
            }
            renderer.destroy()
            return rows
        })
        console.log(JSON.stringify({ run, results }))
        await page.close()
    }
} finally {
    await browser.close()
}
