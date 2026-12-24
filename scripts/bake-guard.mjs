// U4. Bake the Blender rig once. No animation mixer or per-soldier skeleton in the game.
import { guardLods } from './guard-lod.mjs'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { AnimationMixer, DataUtils, LoopOnce, Matrix4, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js'

const dir = new URL('../public/assets/units/guard/', import.meta.url)
await mkdir(dir, { recursive: true })
globalThis.self = globalThis
globalThis.createImageBitmap = async () => ({ width: 1, height: 1 })
const bytes = await readFile(new URL('../assets/blender/guard/guard-motion.glb', import.meta.url))
const { scene, animations } = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    '',
)
const mesh = scene.getObjectByProperty('isSkinnedMesh', true)
const { position, normal, uv, color, skinIndex, skinWeight } = mesh.geometry.attributes
const bones = mesh.skeleton.bones.length
assert.ok(mesh.bindMatrix.equals(new Matrix4()) && mesh.matrixWorld.equals(new Matrix4()))
assert.ok(bones < 256 && position.count < 65536)
const joints = new Uint8Array(position.count * 3)
const ao = new Uint8Array(position.count * 3)
for (let i = 0; i < position.count; i++) {
    assert.ok(Math.abs(1 - skinWeight.getX(i) - skinWeight.getY(i)) < 1e-5)
    joints.set([skinIndex.getX(i), skinIndex.getY(i), Math.round(255 * skinWeight.getY(i))], 3 * i)
    for (let j = 0; j < 3; j++) ao[3 * i + j] = Math.round(color.getComponent(i, j) * 255)
}
// Bake the same seam shading into both packs, leaving shield and sword
// colours as authored. Mirror the Blender helmet and shin fit on LOD 2–4.
const names = mesh.skeleton.bones.map((bone) => bone.name)
function finish(points, normals, coords, shades, skin, hd) {
    for (let i = 0; i < skin.length / 3; i++) {
        const k = 3 * i
        const bone = names[skin[k]]
        if (bone === 'Sword' || bone === 'HandR' || bone === 'HandL') continue
        const x = points[k],
            y = points[k + 1]
        const v = coords[2 * i + 1]
        const tile = Math.floor(4 * coords[2 * i]) + 4 * Math.floor(4 * (hd ? 1 - v : v))
        if (!hd && bone === 'Helm') {
            points[k] = -0.034 + (x + 0.034) * 0.94
            const n = new Vector3().fromArray(normals, k)
            n.x /= 0.94
            n.normalize().toArray(normals, k)
        }
        if (!hd && (bone === 'ShinL' || bone === 'ShinR')) {
            const axis = bone === 'ShinL' ? -0.16 : 0.16
            const calf = Math.max(0, 1 - Math.abs(y - 0.31) / 0.19)
            points[k] += (x - axis) * (0.04 + 0.12 * calf)
            points[k + 2] -= 0.009 * calf
        }
        let shade = 1
        if (tile <= 2 || tile === 5 || tile === 6) shade = 0.88 + 0.12 * Math.max(0, normals[k + 1])
        else if (tile === 8 || tile === 9) shade = 0.87 + 0.12 * Math.cos(53 * x + 4 * y)
        for (let c = 0; c < 3; c++) shades[k + c] = Math.round(shades[k + c] * shade)
    }
}
// Three truncates toward zero. Round to the nearer half so a large
// translation during the draw does not visibly separate steel and leather.
function nearestHalf(value) {
    const bits = DataUtils.toHalfFloat(value)
    return Math.abs(DataUtils.fromHalfFloat(bits + 1) - value) < Math.abs(DataUtils.fromHalfFloat(bits) - value)
        ? bits + 1
        : bits
}
const mixer = new AnimationMixer(scene)
const clips = {},
    poses = []
for (const clip of animations) {
    const frames = Math.round(clip.duration * 60)
    clips[clip.name] = { start: poses.length / (12 * bones), frames }
    const action = mixer.clipAction(clip).reset().setLoop(LoopOnce, 1)
    action.clampWhenFinished = true
    action.play()
    for (let frame = 0; frame <= frames; frame++) {
        mixer.setTime((clip.duration * frame) / frames)
        scene.updateMatrixWorld(true)
        mesh.skeleton.update()
        // Three affine rows (including translation), one RGBA16F texel per row.
        const matrices = mesh.skeleton.boneMatrices
        for (let i = 0; i < bones; i++)
            for (let r = 0; r < 3; r++)
                for (let c = 0; c < 4; c++) {
                    poses.push(nearestHalf(matrices[16 * i + 4 * c + r]))
                }
    }
    action.stop()
}
await MeshoptSimplifier.ready
const indices = Uint16Array.from(mesh.geometry.index.array)
// Small, flat details disappear first under unconstrained simplification.
// Keep the front of the shield emblem, visor opening and sword edge legible.
const lock = new Uint8Array(position.count)
for (let i = 0; i < position.count; i++) {
    const bone = mesh.skeleton.bones[skinIndex.getX(i)].name
    const y = position.getY(i),
        z = position.getZ(i)
    if (bone === 'HandL' && y > 0.84 && y < 1.34 && z > 0.43 && normal.getZ(i) > 0.6) lock[i] = 1
    if (bone === 'Helm' && y > 1.48 && y < 1.61 && z > 0.14 && normal.getZ(i) > 0.25) lock[i] = 1
    if (bone === 'Sword' && y > 1.29) lock[i] = 1
}
// Preserve tubular greaves and boots as closed pieces. Do not let the
// simplifier merge different atlas tiles into a single triangle.
const retained = [],
    upper = []
for (let i = 0; i < indices.length; i += 3) {
    const v = indices[i]
    const joint = mesh.skeleton.bones[skinIndex.getX(v)].name
    const tile = Math.floor(uv.getX(v) * 4) + 4 * Math.floor((1 - uv.getY(v)) * 4)
    if (/^(Shin|Thigh|Boot|Scabbard)/.test(joint) || (joint === 'Helm' && tile === 12)) {
        if (joint.startsWith('Shin') && tile === 6) continue
        if (joint.startsWith('Boot') && tile === 1) continue
        retained.push(indices[i], indices[i + 1], indices[i + 2])
    } else upper.push(indices[i], indices[i + 1], indices[i + 2])
}
const [shell] = MeshoptSimplifier.simplifyWithAttributes(
    Uint16Array.from(upper),
    position.array,
    3,
    uv.array,
    2,
    [0.3, 0.3],
    lock,
    1550 * 3,
    1,
    ['Prune'],
)
const medium = Uint16Array.from([...shell, ...retained])
const [coarse] = MeshoptSimplifier.simplifySloppy(indices, position.array, 3, null, 275 * 3, 1)
// Grid clustering has discrete jumps. Cap its output with a final edge
// collapse so a small change to a greave cannot grow the close shadow pass.
const [shadow] = MeshoptSimplifier.simplify(coarse, position.array, 3, Math.min(166 * 3, coarse.length), 1)
assert.ok(shadow.length > 0 && shadow.length <= 166 * 3)
function pack(header, arrays) {
    const json = Buffer.from(JSON.stringify({ version: 3, ...header }))
    const prefix = Buffer.alloc(4 + Math.ceil(json.length / 4) * 4, 32)
    prefix.writeUInt32LE(prefix.length)
    json.copy(prefix, 4)
    return Buffer.concat([prefix, ...arrays.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength))])
}
finish(position.array, normal.array, uv.array, ao, joints, true)
const header = { vertices: position.count, indices: indices.length, medium: medium.length, shadow: shadow.length }
await writeFile(
    new URL('guard.bin', dir),
    pack(header, [position.array, normal.array, uv.array, ao, joints, indices, medium, shadow]),
)

// Ship the three small meshes and all motion with the game. Missing or late HD
// files only affect surface detail. Colours/roughness use the source palette.
const lod = guardLods(names)
finish(lod.positions, lod.normals, lod.uv, lod.ao, lod.joints, false)
const base = pack({ vertices: lod.positions.length / 3, ranges: lod.ranges, bones, clips }, [
    Float32Array.from(lod.positions),
    Float32Array.from(lod.normals),
    Float32Array.from(lod.uv),
    Uint8Array.from(lod.ao),
    Uint8Array.from(lod.joints),
    Uint16Array.from(lod.indices),
    Uint16Array.from(poses),
])
const blender = await readFile(new URL('blender/guard.py', import.meta.url), 'utf8')
const palette = [...blender.matchAll(/'(\w+)': \('([0-9a-f]{6})', ([.0-9]+), ([.0-9]+)\)/g)]
assert.equal(palette.length, 16)
const albedo = [],
    orm = []
for (const [, , rgb, rough, metal] of palette) {
    albedo.push(...Buffer.from(rgb, 'hex'), 255)
    orm.push(0, Math.round(Number(rough) * 255), Math.round(Number(metal) * 255), 255)
}
console.log(
    'Core',
    lod.ranges.map((r) => r.count / 3),
    base.length,
)
await writeFile(
    new URL('../app/render/three/assets/guardCore.json', import.meta.url),
    JSON.stringify({ albedo, orm, data: base.toString('base64') }) + '\n',
)
// Preserve the source PNGs (including the linear normal and roughness channels).
const end = 20 + bytes.readUInt32LE(12)
const source = JSON.parse(bytes.subarray(20, end))
for (const name of ['Albedo', 'Normal', 'ORM']) {
    const image = source.images.find((i) => i.name === name)
    assert.equal(image.mimeType, 'image/png')
    const view = source.bufferViews[image.bufferView]
    const start = end + 8 + (view.byteOffset ?? 0)
    await writeFile(new URL(name + '.png', dir), bytes.subarray(start, start + view.byteLength))
}
console.log(header)
