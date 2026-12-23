// Evaluate the baked row and its close-up correction at the same instant.
// All distances in the output are measured in millimetres.
import { build } from 'esbuild'

const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            export { DataUtils, Vector3 } from 'three'
            export { METER } from './app/game/dimensions'
            export { B, rigs } from './app/render/three/troopRig'
            export { strideLength } from './app/render/three/troopGait'
            export { troopPoses, TroopMotion } from './app/render/three/troopMotion'
            export { GuardMotion } from './app/render/three/guard'
            export { createGuardCore } from './app/render/three/guardModel'
            export { ContactPoses } from './app/render/three/troopContact'
        `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
})
const {
    DataUtils,
    Vector3,
    METER,
    B,
    rigs,
    strideLength,
    troopPoses,
    TroopMotion,
    GuardMotion,
    createGuardCore,
    ContactPoses,
} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
const guard = createGuardCore(),
    atlas = troopPoses()
const contacts = new Map([guard.poses, atlas].map((tex) => [tex, new ContactPoses(tex)]))
const difficult = process.argv.includes('--difficult')
const grade = Math.tan(Math.PI / 18)

function measure(rig, run, mode) {
    const heavy = rig.id === -1
    const texture = heavy ? guard.poses : atlas
    const contact = contacts.get(texture)
    const movement = heavy ? new GuardMotion() : new TroopMotion()
    const surface = (x, z) =>
        mode === 'steep' ? z * Math.tan(28 * Math.PI / 180) :
        mode === 'steps' ? Math.floor((z / METER + 0.127) / 0.72) * 0.16 * METER :
        mode === 'uphill' ? z * grade : mode === 'downhill' ? -z * grade : mode === 'cross' ? x * grade : 0
    const stride = strideLength(rig.rider, run, rig.scale)
    const count = heavy ? guard.clips[run ? 'Run' : 'Walk'].frames : run ? 24 : 28
    const turning = /left|right/i.test(mode)
    const radius = turning ? (/left/i.test(mode) ? -1 : 1) * (difficult ? (rig.rider ? 1.35 : 0.72) : (rig.rider ? 3 : 2)) * METER : Infinity
    const s = { id: 1, hp: 100, moving: true, state: 'advance', vx: 0, vy: run ? 18 : 6 }
    const feet = heavy
        ? [-1, 1].map((side, i) => [16 + i * 3, new Vector3(0.16 * side, 0, i ? -0.22 : 0.17)])
        : (rig.rider ? rig.limbs : rig.legs).map((limb, i) => [
              (rig.rider ? B.limb : B.hip) + 2 + i * 3,
              (limb.foot ?? limb.ankle).clone().multiplyScalar(rig.scale).setY(0),
          ])
    function point(bone, p) {
        const { width, data } = texture.image
        const component = (row, i) => {
            const offset = row * width * 4 + bone * 12 + i
            const entry = (j) => DataUtils.fromHalfFloat(data[offset + j])
            return p.x * entry(0) + p.y * entry(1) + p.z * entry(2) + entry(3)
        }
        const frame = Math.floor(movement.row)
        const phase = movement.row - frame
        const sample = (row, i) => phase ? component(row, i) * (1 - phase) + component(row + 1, i) * phase : component(row, i)
        const val = (i) => sample(frame, i) * (1 - movement.blend) + sample(movement.incline, i) * movement.blend
        const x = val(0),
            z = val(8),
            c = Math.cos(s.heading),
            sn = Math.sin(s.heading)
        return new Vector3(s.x / METER + c * x + sn * z, surface(s.x, s.y) / METER + val(4), s.y / METER + c * z - sn * x)
    }
    const previous = []
    const max = [0, 0]
    let intervals = 0
    for (let f = 0; f <= 2 * count; f++) {
        const dist = (f * stride) / count,
            angle = dist / radius
        s.gait = dist
        s.x = angle ? radius * (1 - Math.cos(angle)) : 0
        s.y = angle ? radius * Math.sin(angle) : dist
        s.heading = angle
        const time = dist / s.vy
        if (heavy) movement.sample(guard.clips, s, time, surface)
        else movement.sample(rig, s, time)
        const points = [feet.map((args) => point(...args))]
        contact.begin()
        contact.adjust(rig, s, time, surface, 0, movement, 1, true)
        points.push(feet.map((args) => point(...args)))
        for (const i of points[0].keys()) {
            const last = previous[i]
            const landing = rig.rider ? (run ? [0, 3, 17, 20][i] : [0, 14, 21, 7][i]) : (i * count) / 2
            const stance = heavy ? (run ? 0.36 : 0.6) * count : rig.rider ? (run ? 6 : 12) : run ? 8 : 14
            if ((f + count - landing) % count > stance) {
                previous[i] = undefined
                continue
            }
            if (last) {
                intervals++
                for (const [j, set] of points.entries()) {
                    const q = set[i]
                    const error = turning ? q.distanceTo(last[j]) : Math.abs(q.y - surface(q.x * METER, q.z * METER) / METER)
                    max[j] = Math.max(max[j], error * 1000)
                }
            }
            previous[i] = points.map((set) => set[i])
        }
    }
    if (!intervals || !max.every(Number.isFinite)) throw Error(rig.name)
    console.log([rig.name, run ? 'run' : 'walk', mode, intervals, ...max.map((x) => x.toFixed(3))].join(','))
}

console.log('rig,gait,scenario,plantedIntervals,originalMaxMm,correctedMaxMm')
for (const army of Object.values(rigs))
    for (const rig of Object.values(army))
        for (const run of [false, true])
            for (const mode of difficult ? ['steep', 'steps', 'tightLeft', 'tightRight'] : ['uphill', 'downhill', 'cross', 'left', 'right']) measure(rig, run, mode)
