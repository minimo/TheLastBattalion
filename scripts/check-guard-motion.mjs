// CPU skinning of the exported GLB. Ignores textures, but evaluates the same
// interpolated tracks, weights and vertex positions as the WebGL viewer.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { AnimationMixer, LoopOnce, Vector3, Ray, Matrix4 } from 'three'

globalThis.self = globalThis
globalThis.createImageBitmap = async () => ({ width: 1, height: 1 })
const bytes = await readFile(new URL('../assets/blender/guard/guard-motion.glb', import.meta.url))
const { scene, animations } = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    '',
)
const mesh = scene.getObjectByProperty('isSkinnedMesh', true)
const { position, skinIndex, skinWeight } = mesh.geometry.attributes
const bones = mesh.skeleton.bones
const mixer = new AnimationMixer(scene)
const items = {}
let blade = -1,
    tip = -Infinity
for (let i = 0; i < position.count; i++) {
    const name = bones[skinIndex.getX(i)].name
    const sum = skinWeight.getX(i) + skinWeight.getY(i) + skinWeight.getZ(i) + skinWeight.getW(i)
    assert.ok(Math.abs(sum - 1) < 1e-4)
    if (name === 'Sword' && position.getY(i) > tip) {
        tip = position.getY(i)
        blade = i
    }
    ;(items[name] ??= []).push(i)
}
const point = new Vector3()
const get = (i) => mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld)
const at = (name) => scene.getObjectByName(name).getWorldPosition(new Vector3())
const durations = {
    Idle: 150,
    Draw: 36,
    Walk: 60,
    Run: 31,
    Strike: 39,
    Block: 63,
    Hit: 33,
    Fall: 75,
    WalkUp: 60,
    WalkDown: 60,
    RunUp: 31,
    RunDown: 31,
}
assert.deepEqual(animations.map((c) => c.name).sort(), Object.keys(durations).sort())
assert.equal(bones.length, 21)
assert.equal(mesh.geometry.index.count, 5368 * 3)
const shieldIndex = bones.findIndex((b) => b.name === 'HandL')
const shield = []
const indices = mesh.geometry.index.array
for (let i = 0; i < indices.length; i += 3) {
    const ids = indices.subarray(i, i + 3)
    if (ids.every((k) => skinIndex.getX(k) === shieldIndex))
        shield.push(Array.from(ids, (k) => new Vector3().fromBufferAttribute(position, k)))
}
assert.ok(shield.length > 100)
const bladeLength = new Vector3().fromBufferAttribute(position, blade).distanceTo(new Vector3(0.3424, 1.16, 0.2438))
for (const clip of animations) {
    assert.ok(Math.abs(clip.duration - durations[clip.name] / 60) < 0.00001)
    let drift = 0
    const hits = [],
        intrusions = new Set()
    let start
    const a = mixer.clipAction(clip)
    a.reset().setLoop(LoopOnce, 1)
    a.clampWhenFinished = true
    a.play()
    const slope = ((clip.name.endsWith('Up') ? 1 : clip.name.endsWith('Down') ? -1 : 0) * Math.PI) / 18
    const floor = new Vector3(0, Math.cos(slope), -Math.sin(slope))
    let lowest = Infinity,
        highest = -Infinity,
        lowpart,
        badAt,
        maxSlip = 0,
        maxAir = 0
    const running = clip.name.startsWith('Run')
    const walking = running || clip.name.startsWith('Walk')
    const steps = Math.round(clip.duration * 240)
    for (let f = 0; f <= steps; f++) {
        const t = f / steps
        mixer.setTime(t * clip.duration)
        scene.updateMatrixWorld(true)
        mesh.skeleton.update()
        if (walking && f === 0) {
            // Left foot lands with the opposite hand forward. The rear
            // heel recovers early and the elbow stays bent when running.
            const arm = at('ArmR'), hand = at('HandR'), heel = at('BootR')
            assert.ok(hand.z > arm.z + 0.15 && heel.z < at('ThighR').z, clip.name + ' arm swing')
            assert.ok(running ? heel.dot(floor) > 0.22 : heel.dot(floor) < 0.12, clip.name + ' heel')
            assert.ok(running ? arm.y - hand.y < 0.25 : arm.y - hand.y > 0.35, clip.name + ' elbow')
        }
        const inv = new Matrix4().fromArray(mesh.skeleton.boneMatrices, 16 * shieldIndex).invert()
        for (const [name, ids] of Object.entries(items)) {
            let low = Infinity
            for (const i of ids) {
                const p = get(i)
                low = Math.min(low, p.dot(floor))
                highest = Math.max(highest, p.y)
                // Interior of the heater shield, in the bind space of guard.py.
                // Leave 3 mm around the rim to allow for the faceted surface.
                if (name !== 'HandL') {
                    p.applyMatrix4(inv)
                    const x = p.x * 100 + 24.7,
                        y = p.y * 100
                    if (Math.abs(x) < 26.7 && y < 144.7 - 4 * (x / 27) ** 2 && y > 65.3 + 31 * Math.abs(x / 27) ** 1.65) {
                        const depth = 52.3 - 0.012 * x * x + 0.22 * x + 0.08 * (y - 108) - p.z * 100
                        if (depth > 0.3 && depth < 2.7) intrusions.add(name)
                    }
                }
            }
            if (clip.name === 'Fall' && f === steps && name === 'Helm') assert.ok(low < 0.05, 'Head remains elevated')
            if (low < lowest) {
                lowest = low
                lowpart = name
                badAt = f
            }
            if (walking && (name === 'BootL' || name === 'BootR')) {
                const phase = (t + (name === 'BootL' ? 0 : 0.5)) % 1
                const stance = running ? 0.36 : 0.54
                if (phase < stance) {
                    const foot = at(name)
                    const z = foot.y * Math.sin(slope) + foot.z * Math.cos(slope)
                    maxSlip = Math.max(maxSlip, Math.abs(z - (running ? 1.95 : 1.24) * (stance / 2 - phase)))
                    maxAir = Math.max(maxAir, Math.abs(low))
                }
            }
        }
        if (!f) start = Float32Array.from(mesh.skeleton.boneMatrices)
        if (f === steps && !['Fall', 'Draw'].includes(clip.name)) {
            const delta = Math.max(...mesh.skeleton.boneMatrices.map((v, i) => Math.abs(v - start[i])))
            assert.ok(delta < 0.0001, clip.name + ' loop ' + delta)
        }
        const sword = at('Sword'),
            end = get(blade).clone()
        assert.ok(Math.abs(sword.distanceTo(end) - bladeLength) < 0.001, 'Grip drift')
        if (!walking && clip.name !== 'Idle' && (clip.name !== 'Draw' || t >= 0.28))
            drift = Math.max(drift, sword.distanceTo(at('HandR')))
        sword.applyMatrix4(inv)
        const line = new Ray(sword, end.applyMatrix4(inv).sub(sword).normalize())
        if (
            shield.some(([a, b, c]) => {
                const p = line.intersectTriangle(a, b, c, false, point)
                return p && p.distanceTo(sword) < bladeLength
            })
        )
            hits.push(f)
        if (clip.name === 'Strike' && f === 48) {
            const grip = at('HandR'),
                tip = get(blade)
            const contact = grip.lerp(tip, (1.2 - grip.z) / (tip.z - grip.z))
            assert.ok(tip.z > 1.2 && Math.abs(contact.x) < 0.12 && Math.abs(contact.y - 1.15) < 0.15)
            console.log(
                'Contact at 200 ms:',
                contact.toArray().map((n) => +n.toFixed(3)),
            )
        }
    }
    console.log(
        clip.name,
        'ground mm',
        (lowest * 1000).toFixed(2),
        lowpart,
        badAt,
        'height',
        highest.toFixed(2),
        'slip,air mm',
        (maxSlip * 1000).toFixed(2),
        (maxAir * 1000).toFixed(2),
    )
    // At 240 Hz, the independent blade and articulated arm interpolate
    // differently between Blender's 120 Hz keys during the fastest slash.
    assert.ok(drift < 0.003, clip.name + ' grip drift ' + drift)
    assert.equal(hits.length, 0, clip.name + ' blade crosses shield at sample ' + hits[0])
    assert.ok(lowest > -0.002 && maxAir < 0.002 && maxSlip < 0.001, clip.name + ' ground')
    assert.equal(intrusions.size, 0, clip.name + ' shield overlap: ' + [...intrusions].join(', '))
    a.stop()
}
