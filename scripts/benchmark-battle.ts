// node_modules/.bin/esbuild scripts/benchmark-battle.ts --bundle --platform=node | node
// 描画・ストアを通さず、同じ入力で戦闘と指揮AIの処理時間だけを測る。
import { createBattle, orderArmy, updateBattle } from '../app/game/battle'
import { createCpuCommander } from '../app/game/cpuCommander'
import { cpuDeployment, defaultDeployment } from '../app/game/deployment'
import { generateMap } from '../app/game/mapGenerator'
import { createMulberry32, hashString } from '../app/game/random'
import { refreshVision } from '../app/game/vision'
import { createWeatherState } from '../app/game/weather'
import { distribution } from '../app/render/renderProfile'

const seed = '1', mode = 'field', map = 'standard'
const minutes = Number(process.env.MINUTES_GAME ?? 4)
if (!Number.isInteger(minutes) || minutes < 1) throw Error('MINUTES_GAME must be a positive integer')
const random = createMulberry32(hashString(seed))
const { mapGrid } = generateMap(random, map)
const battle = createBattle(mapGrid, random, mode, { player: defaultDeployment(mode, 'player'), cpu: cpuDeployment(mode, random) })
battle.dayTime = 720
battle.weather = createWeatherState('clear', map, seed)
refreshVision(battle)
const commander = createCpuCommander(battle)
orderArmy(battle, 'player', 'charge')

const dt = .05
for (let minute = 1; minute <= minutes && !battle.winner; minute++) {
    const samples: number[] = []
    for (let tick = 0; tick < 60 / dt && !battle.winner; tick++) {
        const start = performance.now()
        updateBattle(battle, dt)
        commander.update(dt)
        samples.push(performance.now() - start)
    }
    console.log(JSON.stringify({
        seed, map, seconds: Math.round(battle.time), dt, tickMs: distribution(samples),
        meanMs: samples.reduce((sum, value) => sum + value, 0) / samples.length,
        soldiers: battle.soldiers.length, fighting: battle.soldiers.filter(s => s.state === 'fight').length,
        killed: battle.killed, arrows: battle.arrows.length, visionVersion: battle.vision.version, pendingPaths: battle.paths.pendingCount,
    }))
}
