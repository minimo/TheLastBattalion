import { build } from 'esbuild'
import * as T from 'three'
import path from 'node:path'
// Pass a checkout containing the pre-change app and its installed dependencies.
// Alternate the order on every tick, using identical transforms for both builds.
if (!process.argv[2]) throw new Error('Usage: node scripts/benchmark-unit-actions.mjs <baseline-directory>')
const base = path.resolve(process.argv[2])
const variants = await Promise.all(
    [base, process.cwd()].map(async (root) => {
        const result = await build({
            stdin: { resolveDir: root, contents: "export {createArmyRenderer} from './app/render/three/army'" },
            bundle: true,
            write: false,
            format: 'esm',
            platform: 'node',
            minify: false,
        })
        return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
    }),
)
const median = (a) => a.slice().sort((a, b) => a - b)[Math.floor(a.length / 2)]
const empty = new Set(),
    height = () => 0
for (const test of ['wide', 'close', 'rest', 'march']) {
    const march = test === 'march',
        rest = test === 'rest',
        close = test === 'close'
    const camera = new T.PerspectiveCamera(50, 16 / 9, 1, 5000)
    camera.position.set(0, close ? 35 : march ? 680 : 108, close ? 61 : march ? 840 : 118)
    camera.lookAt(0, 3.5, 0)
    const light = new T.DirectionalLight()
    light.position.set(200, 750, 200)
    light.target.position.set(0, 0, 0)
    light.castShadow = true
    const view = { camera, light, viewportHeight: 720, guardDetail: false }
    const army = variants.map((v) => v.createArmyRenderer(new T.Scene()))
    const timings = [[], []]
    const types = march
        ? ['infantry', 'pikeman', 'archer', 'cavalry', 'supply', 'engineer', 'scout']
        : ['pikeman', 'infantry', 'infantry', 'engineer', 'infantry', 'cavalry', 'pikeman']
    const units = Array.from({ length: march ? 10000 : 2400 }, (_, i) => {
        const row = Math.floor(i / (march ? 100 : 60)),
            col = i % (march ? 100 : 60)
        return {
            id: 100000 + i,
            owner: row % 2 ? 'cpu' : 'player',
            type: types[(row + col) % 7],
            state: march ? 'advance' : rest ? 'hold' : 'fight',
            tired: rest && (100000 + i) % 3 === 0,
            hp: 100,
            heading: row % 2 ? Math.PI : 0,
            crowding: march ? 0 : col % 2,
            moving: march,
            vx: 0,
            vy: march ? 6 : 0,
            arrows: 4,
            aim: 0,
            attackTimer: 1,
            gait: 0,
            swing: 0,
            squadId: 1,
            x: (col - (march ? 49.5 : 29.5)) * 4.5,
            y: (row - (march ? 49.5 : 19.5)) * 5.5,
        }
    })
    const loops = march ? 110 : 220
    for (let block = 0; block < 11; block++) {
        let total = [0, 0]
        for (let i = 0; i < loops; i++) {
            const tick = block * loops + i
            for (const s of units)
                if (march) {
                    s.gait = tick * 0.1
                    s.y += 0.01
                } else if (!rest) s.swing = Math.max(0, 27 - ((tick + s.id * 17) % 54)) / 60
            for (const j of i % 2 ? [0, 1] : [1, 0]) {
                const start = performance.now()
                army[j].update(units, [], [], height, tick / 60, tick / 60, empty, empty, empty, view)
                total[j] += performance.now() - start
            }
        }
        if (block >= 2) for (let j = 0; j < 2; j++) timings[j].push(+(total[j] / loops).toFixed(4))
    }
    const [before, after] = army.map((r) => r.stats.renderedSoldiers)
    if (!before || before !== after) throw Error('Different coverage: ' + before + ' / ' + after)
    console.log(JSON.stringify({ test, rendered: before, medianMs: timings.map(median), samples: timings }))
    for (const r of army) r.destroy()
}
