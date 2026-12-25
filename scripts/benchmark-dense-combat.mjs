// Compare deterministic simulation updates in alternating order. Keep setup,
// checking and the first 20 warm-up ticks outside the reported timings.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import path from 'node:path'

if (!process.argv[2]) throw Error('Usage: node scripts/benchmark-dense-combat.mjs <baseline-directory>')
async function scenario(root) {
    const { outputFiles } = await build({
        stdin: {
            resolveDir: path.resolve(root),
            contents: `
                export { createBattle, spawnSoldier, orderArmy, updateBattle } from './app/game/battle'
                export { createCpuCommander } from './app/game/cpuCommander'
                export { cpuDeployment, defaultDeployment } from './app/game/deployment'
                export { generateMap } from './app/game/mapGenerator'
                export { createMulberry32, hashString } from './app/game/random'
                export { refreshVision } from './app/game/vision'
                export { createWeatherState } from './app/game/weather'
            `,
        },
        platform: 'node', format: 'esm', bundle: true, write: false,
    })
    const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
    const seed = '1', mode = 'field', map = 'standard'
    const random = api.createMulberry32(api.hashString(seed))
    const { mapGrid } = api.generateMap(random, map)
    const battle = api.createBattle(mapGrid, random, mode, {
        player: api.defaultDeployment(mode, 'player'), cpu: api.cpuDeployment(mode, random),
    })
    battle.dayTime = 720
    battle.weather = api.createWeatherState('clear', map, seed)
    api.refreshVision(battle)
    const commander = api.createCpuCommander(battle)
    const home = battle.homes.player
    const x = home.x + home.front * 410, z = home.y + 210
    for (const owner of ['player', 'cpu']) {
        const ranks = battle.soldiers.filter(s => s.owner === owner)
        const squads = battle.squads.filter(s => s.owner === owner && ['infantry', 'pikeman', 'cavalry'].includes(s.type))
        while (ranks.length < 5000) {
            const squad = squads[ranks.length % squads.length]
            ranks.push(api.spawnSoldier(battle, squad, x, z))
            squad.size = squad.count
        }
        ranks.forEach((s, i) => {
            s.x = x + ((i % 100) - 49.5) * 4.5
            s.y = z + (Math.floor(i / 100) * 2 + Number(owner === 'cpu') - 49.5) * 5.5
            s.heading = owner === 'cpu' ? Math.PI : 0
        })
    }
    battle.hash.rebuild(battle.soldiers)
    for (const owner of ['cpu', 'player']) api.orderArmy(battle, owner, 'charge')
    return {
        battle,
        samples: [],
        tick() {
            api.updateBattle(battle, 0.05)
            commander.update(0.05)
        },
    }
}
const cases = [await scenario(process.argv[2]), await scenario(process.cwd())]
const fields = ['id', 'x', 'y', 'targetId', 'state', 'hp', 'heading', 'weaponReady', 'swing', 'arrows']
for (let tick = 0; tick < 180; tick++) {
    for (const index of [tick % 2, 1 - tick % 2]) {
        const run = cases[index]
        const start = performance.now()
        run.tick()
        if (tick >= 20) run.samples.push(performance.now() - start)
    }
    const [a, b] = cases.map(run => run.battle)
    assert.deepEqual(a.killed, b.killed)
    assert.equal(a.arrows.length, b.arrows.length)
    assert.equal(a.soldiers.length, b.soldiers.length)
    for (let i = 0; i < a.soldiers.length; i++) {
        for (const key of fields) {
            if (a.soldiers[i][key] !== b.soldiers[i][key])
                assert.fail(`Tick ${tick + 1}, soldier ${a.soldiers[i].id}, field ${key}`)
        }
    }
}
for (const [index, { battle, samples }] of cases.entries()) {
    samples.sort((a, b) => a - b)
    console.log(JSON.stringify({
        version: index ? 'current' : 'baseline', ticks: samples.length,
        medianMs: samples[80], p95Ms: samples[152], meanMs: samples.reduce((a, b) => a + b) / samples.length,
        soldiers: battle.soldiers.length, fighting: battle.soldiers.filter(s => s.state === 'fight').length,
        killed: battle.killed, arrows: battle.arrows.length,
    }))
}
