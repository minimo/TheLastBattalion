// Print one cycle of ground-contact statistics per rig and gait. Read the
// same half-float transforms and frame indices as the battlefield renderer.
import { build } from 'esbuild'

const bundle = await build({
    stdin: {
        resolveDir: process.cwd(),
        contents: `
            export { DataUtils, Vector3 } from 'three'
            export { METER } from './app/game/dimensions'
            export { B, bones, troops } from './app/render/three/troopRig'
            export { strideLength } from './app/render/three/troopGait'
            export { troopPoses, TroopMotion } from './app/render/three/troopMotion'
        `,
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
})
const { DataUtils, Vector3, METER, B, bones, troops, strideLength, troopPoses, TroopMotion } = await import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)
const rows = Float32Array.from(troopPoses().image.data, DataUtils.fromHalfFloat)
const motion = new TroopMotion()

function measure(rig, run) {
    const count = run ? 24 : 28
    const distance = strideLength(rig.rider, run, rig.scale) / count
    const soldier = { id: 1, hp: 100, moving: true, vx: 0, vy: run ? 18 : 6, state: 'advance' }
    const legs = rig.rider ? rig.limbs : rig.legs
    let error = 0,
        airborne = 0,
        planted = 0,
        stretch = 0
    const previous = []
    function position(bone, p) {
        const k = (motion.row * bones + bone) * 12
        const at = (i) => (p.x * rows[i] + p.y * rows[i + 1] + p.z * rows[i + 2]) * rig.scale + rows[i + 3]
        return new Vector3(at(k), at(k + 4), at(k + 8))
    }
    for (let f = 0; f <= count; f++) {
        soldier.gait = f * distance
        motion.sample(rig, soldier, 0)
        let lowest = Infinity
        for (const [i, leg] of legs.entries()) {
            const bone = (rig.rider ? B.limb : B.hip) + 3 * i
            const foot = leg.foot ?? leg.ankle,
                joint = leg.knee ?? leg.joint
            const sole = foot.clone().setY(0)
            const p = position(bone + 2, sole),
                last = previous[i]
            if (last && Math.max(p.y, last.y) < 0.0005) {
                planted++
                error = Math.max(error, Math.abs(p.z - last.z + distance / METER))
            }
            previous[i] = p
            // Sample both ends of the sole so a raised heel alone is not flight.
            for (const dz of rig.rider ? [-11, 20] : [-11.2, 22.4])
                lowest = Math.min(lowest, position(bone + 2, sole.clone().setZ(sole.z + dz)).y)
            const knee = position(bone, joint)
            stretch = Math.max(
                stretch,
                position(bone, leg.hip).distanceTo(knee) / (rig.scale * leg.hip.distanceTo(joint)),
                position(bone + 2, foot).distanceTo(knee) / (rig.scale * joint.distanceTo(foot)),
            )
        }
        if (f < count && lowest > 0.002) airborne++
    }
    return [rig.name, run ? 'run' : 'walk', (error * 1000).toFixed(3), airborne, planted, stretch.toFixed(2)]
}

console.log('rig,mode,maxPlantStepErrorMm,airborneFrames,plantedIntervalsTotal,maxLegSegmentLengthRatio')
for (const rig of troops) for (const run of [false, true]) console.log(measure(rig, run).join(','))
