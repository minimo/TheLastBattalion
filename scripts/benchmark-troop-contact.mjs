// Measure camera selection and the 12 near poses independently of WebGL and AI.
// Run at the repository root. Durations are per frame, averaged within each batch.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

async function setup(root) {
    const bundle = await build({
        stdin: {
            resolveDir: root,
            contents: `
            export { Group, PerspectiveCamera, DirectionalLight, Texture } from 'three'
            export { guardModel } from './app/render/three/guardModel'
            export { createTroopRenderer } from './app/render/three/troopRenderer'
            export { createArmyVisibility } from './app/render/three/armyVisibility'
            export { rigs, types } from './app/render/three/troopRig'
        `,
        },
        bundle: true,
        write: false,
        platform: 'node',
        format: 'esm',
    })
    const {
        Group,
        PerspectiveCamera,
        DirectionalLight,
        Texture,
        guardModel,
        createTroopRenderer,
        createArmyVisibility,
        rigs,
        types,
    } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
    const camera = new PerspectiveCamera(42, 16 / 9, 0.1, 5000)
    const view = { camera, light: new DirectionalLight(), guardDetail: true, viewportHeight: 900 }
    const visibility = createArmyVisibility()
    const ground = (x, z) => 0.12 * x - 0.15 * z
    const height = (s) => rigs[s.owner][s.type].height
    const soldiers = Array.from({ length: 2400 }, (_, i) => ({
        id: i + 1,
        owner: i % 2 ? 'cpu' : 'player',
        type: types[i % types.length],
        x: ((i % 60) - 29.5) * 2,
        y: (Math.floor(i / 60) - 19.5) * 2,
        heading: 0,
        hp: 100,
        state: 'hold',
        moving: false,
        vx: 0,
        vy: 0,
        gait: 0,
        swing: 0,
        aim: 0,
    }))
    // Exclude asynchronous asset creation and mesh construction from the timed loops.
    const bytes = new Uint8Array(readFileSync('public/assets/units/guard/guard.bin'))
    const renderer = createTroopRenderer(new Group(), async (core) =>
        guardModel(bytes.buffer, new Texture(), new Texture(), new Texture(), core),
    )
    function prepare(list) {
        camera.position.set(0, 14, 45)
        camera.lookAt(0, 4, 0)
        visibility.prepare(list, ground, 0, height, view)
    }
    prepare(soldiers)
    renderer.select(soldiers, visibility, view)
    await Promise.resolve()
    const group = soldiers.slice(0, 12).map((s) => ({ ...s }))
    for (let i = 0; i < group.length; i++) {
        group[i].x = ((i % 4) - 1.5) * 3
        group[i].y = (Math.floor(i / 4) - 1) * 3
    }
    function draw(i) {
        renderer.select(group, visibility, view)
        for (const s of group) renderer.write(s, ground(s.x, s.y), i / 60, ground, visibility, true)
        return renderer.finish()
    }
    // Keep all twelve near the camera. A zero radius is a straight uphill walk.
    function travel(speed, radius) {
        for (const s of group) {
            s.moving = true
            s.state = 'advance'
        }
        return (i) => {
            const distance = (i * speed) / 60
            const heading = radius ? distance / radius : Math.PI
            const dx = radius * (1 - Math.cos(heading))
            const dz = radius ? radius * Math.sin(heading) : 15 - distance
            for (let j = 0; j < group.length; j++) {
                const s = group[j]
                s.heading = heading
                s.gait = distance
                s.vx = speed * Math.sin(heading)
                s.vy = speed * Math.cos(heading)
                s.x = ((j % 4) - 1.5) * 3 + dx
                s.y = (Math.floor(j / 4) - 1) * 3 + dz
            }
            visibility.prepare(group, ground, i / 60, height, view)
            draw(i)
        }
    }
    return {
        'select-2400': () => {
            return () => renderer.select(soldiers, visibility, view)
        },
        'rest-12': () => {
            prepare(group)
            draw(0)
            return draw
        },
        'walk-12': () => travel(6, 0),
        'turn-12': () => travel(6, 6),
        'run-turn-12': () => travel(15, 8),
        destroy: renderer.destroy,
    }
}

// Set BASELINE to a second checkout to alternate batches on the same CPU.
const variants = []
if (process.env.BASELINE) variants.push(await setup(resolve(process.env.BASELINE)))
variants.push(await setup(process.cwd()))
console.log('workload,variant,min_us,median_us,max_us')
for (const name of ['select-2400', 'rest-12', 'walk-12', 'turn-12', 'run-turn-12']) {
    const runs = variants.map((v, i) => ({
        label: i === variants.length - 1 ? 'current' : 'baseline',
        frame: v[name](),
        samples: [],
    }))
    for (let batch = -3; batch < 11; batch++) {
        runs.reverse()
        for (const run of runs) {
            const start = performance.now()
            for (let i = 0; i < 300; i++) run.frame(i)
            if (batch >= 0) run.samples.push(((performance.now() - start) * 1000) / 300)
        }
    }
    for (const { label, samples } of runs) {
        samples.sort((a, b) => a - b)
        console.log([name, label, ...[samples[0], samples[5], samples[10]].map((us) => us.toFixed(2))].join(','))
    }
}
for (const v of variants) v.destroy()
