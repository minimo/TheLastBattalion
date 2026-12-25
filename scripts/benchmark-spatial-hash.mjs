// Run against the pre-change app, alternating implementations in one process.
// Keep grid layout, live/dead state, candidate order and positions identical.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import path from 'node:path'

if (!process.argv[2]) throw Error('Usage: node scripts/benchmark-spatial-hash.mjs <baseline-directory>')
async function compile(root) {
    const { outputFiles } = await build({
        entryPoints: [path.resolve(root, 'app/game/spatialHash.ts')],
        platform: 'node', format: 'esm', bundle: true, write: false,
    })
    const module = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
    return module.createSpatialHash()
}
const grids = [await compile(process.argv[2]), await compile(process.cwd())]
for (const count of [3000, 10000]) {
    const soldiers = Array.from({ length: count }, (_, id) => ({
        id, x: 1700 + (id % 100) * 4.5, y: 1700 + Math.floor(id / 100) * 5.5,
        state: 'advance', owner: id % 2 ? 'player' : 'cpu',
    }))
    const results = [[], []]
    for (let pass = 0; pass < 23; pass++) {
        for (const j of [pass % 2, 1 - pass % 2]) {
            const grid = grids[j]
            const start = performance.now()
            for (let i = 0; i < 20; i++) grid.rebuild(soldiers, true)
            if (pass >= 4) results[j].push((performance.now() - start) / 20)
        }
        for (const s of soldiers) {
            if (s.id % 43 === pass) s.state = 'dead'
            if (s.id % 31 === 0) {
                const views = grids.map((grid) => {
                    const near = []
                    const length = grid.collectContacts(s, 9, 7, near)
                    return near.slice(0, length).map((o) => o.id)
                })
                assert.deepEqual(views[0], views[1])
            }
            s.x += 0.33
        }
    }
    const median = results.map((r) => r.sort((a, b) => a - b)[Math.floor(r.length / 2)])
    console.log(JSON.stringify({ count, beforeMs: median[0], afterMs: median[1] }))
}
