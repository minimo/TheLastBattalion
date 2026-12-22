// Measure 10,000 moving ground samples without WebGL. Set BASELINE to a second
// checkout to compare the exact terrain and interleave the timing batches.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'

async function setup(root) {
    const result = await build({
        stdin: {
            resolveDir: root,
            contents: `
                export { generateMap } from './app/game/mapGenerator'
                export { MAP_TYPES } from './app/game/mapType'
                export { createMulberry32, hashString } from './app/game/random'
                export * from './app/game/fortLayout'
                export { TILE_PX, TILE } from './app/game/constants'
                export { createHeightfield } from './app/render/three/heightfield'
                export { createLandscape } from './app/render/three/landscape'
            `,
        },
        platform: 'node', format: 'esm', bundle: true, write: false,
    })
    return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
}

function landscape(api, grid, type, forts) {
    const field = api.createHeightfield(grid, [], type)
    const shape = api.createFortGroundSampler?.(forts) ?? ((x, y, h) => {
        for (const fort of forts) h = api.fortGroundAt(fort, x, y, fort.groundHeight, h) ?? h
        return h
    })
    return { field, surface: api.createLandscape(grid, field, [], shape).surfaceAt, times: [] }
}

const current = await setup(process.cwd())
const baseline = process.env.BASELINE && await setup(resolve(process.env.BASELINE))
const { TILE_PX, TILE, MAP_TYPES, generateMap, createMulberry32, hashString, fortCenter } = current
console.log('map,bridgeTiles,comparedPoints,beforeMs,afterMs')
for (const type of MAP_TYPES) {
    const rng = createMulberry32(hashString('1'))
    const { mapGrid: grid } = generateMap(rng, type)
    const mid = (grid.length - 1) / 2
    const forts = [
        { kind: 'camp', front: 1, originGx: mid - 100, originGy: mid - 24, groundHeight: 9.3 },
        { kind: type === 'demonland' ? 'castle' : 'camp', front: -1, originGx: mid + 64, originGy: mid - 24, groundHeight: 12.1 },
    ]
    const after = landscape(current, grid, type, forts)
    const before = baseline && landscape(baseline, grid, type, forts)
    let points = 0, bridges = 0
    function check(x, y) {
        if (!before) return
        const a = before.surface(x, y), b = after.surface(x, y)
        if (!Object.is(a, b)) throw Error(`${type} (${x}, ${y}) ${a} → ${b}`)
        points++
    }
    if (before) assert.deepEqual(before.field.heights, after.field.heights)
    const edges = [-16, -12, -8, -7, 0, 7, 8, 12, 16]
    for (let j = 0; j < grid.length; j++) for (let i = 0; i < grid.length; i++) {
        check(i * TILE_PX, j * TILE_PX)
        check((i + rng() - .5) * TILE_PX, (j + rng() - .5) * TILE_PX)
        if (grid[j][i] !== TILE.BRIDGE) continue
        bridges++
        for (const x of edges) for (const y of edges) for (const eps of [-1e-9, 0, 1e-9]) {
            check(i * TILE_PX + x + eps, j * TILE_PX + y - eps)
        }
    }
    for (const fort of forts) {
        const c = fortCenter(fort)
        for (let i = 0; i < 15000; i++) check(c.x + rng() * 1800 - 900, c.y + rng() * 1800 - 900)
    }

    const coords = Array.from({ length: 10000 }, (_, i) => [
        (mid - 18) * TILE_PX + (i % 124) * 4.5,
        (mid - 11) * TILE_PX + Math.floor(i / 124) * 4.5,
    ])
    const runs = before ? [before, after] : [after]
    for (let batch = 0; batch < 13; batch++) {
        let previous
        for (const run of runs.reverse()) {
            let sum = 0
            const start = performance.now()
            for (let frame = 0; frame < 10; frame++) {
                for (const [x, y] of coords) sum += run.surface(x, y + (frame + batch) * .1)
            }
            if (batch >= 4) run.times.push((performance.now() - start) / 10)
            if (previous !== undefined) assert.equal(sum, previous)
            previous = sum
        }
    }
    const median = run => run.times.sort((a, b) => a - b)[4].toFixed(3)
    console.log([type, bridges, points, before ? median(before) : '', median(after)].join(','))
}
