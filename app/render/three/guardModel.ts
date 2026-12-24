import * as THREE from 'three'
import { bakeFalls, fallRows } from './troopFall'
import { restingPose } from './troopRest'
import { METER } from '../../game/dimensions'
import { bodyVariation, colourVariation, poseRows, wearFragment, wearVarying } from './troopVariation'
import coreData from './assets/guardCore.json'

interface Clip {
    start: number
    frames: number
}
const gaits = ['Walk', 'Run', 'WalkUp', 'WalkDown', 'RunUp', 'RunDown'] as const
type Gait = (typeof gaits)[number]
type Motion = 'Draw' | 'Idle' | 'Strike' | 'Block' | 'Hit' | 'Fall' | Gait
export type GuardClips = Record<Motion | 'CloseStrike' | 'HitRight' | 'Rest' | 'Falls' | `Armed${Gait}`, Clip>

export interface GuardRange {
    start: number
    count: number
}
interface Header {
    version: number
    vertices: number
    indices: number
    medium: number
    shadow: number
    bones: number
    clips: Record<Motion, Clip>
    ranges: GuardRange[]
}

// Both packs use the same vertex format, bone indices and rest coordinates.
function unpack(bytes: ArrayBuffer, core: boolean) {
    let offset = new DataView(bytes).getUint32(0, true)
    const header: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, offset - 4)))
    if (header.version !== 3) throw new Error('Unsupported guard asset')
    const { vertices, indices, medium, shadow } = header
    const geometry = new THREE.BufferGeometry()
    function attribute(
        name: string,
        size: number,
        Type: Float32ArrayConstructor | Uint8ArrayConstructor,
        normalized = false,
    ) {
        const data = new Type(bytes, offset, vertices * size)
        offset += data.byteLength
        geometry.setAttribute(name, new THREE.BufferAttribute(data, size, normalized))
    }
    attribute('position', 3, Float32Array)
    attribute('normal', 3, Float32Array)
    attribute('uv', 2, Float32Array)
    attribute('color', 3, Uint8Array, true)
    attribute('guardJoints', 3, Uint8Array)
    const count = core ? header.ranges.reduce((n, r) => n + r.count, 0) : indices + medium + shadow
    if (!Number.isInteger(count) || count <= 0) throw new Error('Invalid guard indices')
    const index = new Uint16Array(bytes, offset, count)
    geometry.setIndex(new THREE.BufferAttribute(index, 1))
    applySurface(geometry, core)
    return { header, geometry, offset: offset + index.byteLength }
}
// Three columns of a mat3x4 store the transposed affine transform. Each vertex
// uses at most two bones. Read the second pose only while interpolating.
const skinning = /* glsl */ `
uniform highp sampler2D guardBones;
uniform float guardScale;
attribute vec3 guardJoints;
attribute vec4 guardPose;
attribute vec4 guardRoot;
mat3 guardTurn() {
    float c = guardPose.x, s = guardPose.w;
    return mat3(c,0.,-s, 0.,1.,0., s,0.,c);
}
mat3x4 guardBone(int bone, int row) {
    #ifdef GUARD_GAIT
    // The guard's frames are adjacent rows. Interpolate only vertically,
    // sampling the centre of each matrix column in both colour and depth.
    vec2 p = (vec2(bone * 3, row) + vec2(0.5, 0.5 + fract(guardRoot.w))) / vec2(textureSize(guardBones, 0));
    return mat3x4(textureLod(guardBones, p, 0.0),
                  textureLodOffset(guardBones, p, 0.0, ivec2(1, 0)),
                  textureLodOffset(guardBones, p, 0.0, ivec2(2, 0)));
    #else
    ivec2 p = ivec2(bone * 3, row);
    return mat3x4(texelFetch(guardBones, p, 0),
                  texelFetchOffset(guardBones, p, 0, ivec2(1, 0)),
                  texelFetchOffset(guardBones, p, 0, ivec2(2, 0)));
    #endif
}
mat3x4 guardFrame(int row) {
    mat3x4 a = guardBone(int(guardJoints.x), row);
    #ifdef GUARD_RIGID
    return a;
    #else
    if (guardJoints.z == 0.0) return a;
    return a + (guardBone(int(guardJoints.y), row) - a) * (guardJoints.z / 255.0);
    #endif
}
mat3x4 guardTransform() {
    mat3x4 a = guardFrame(int(guardRoot.w));
    if (guardPose.z == 0.0) return a;
    return a + (guardFrame(int(guardPose.y) & ${poseRows - 1}) - a) * guardPose.z;
}
`

// Every triangle of the built-in meshes lies on one palette tile. Resolve
// the tile once per vertex, keeping the standard physical lighting model.
function applySurface(geometry: THREE.BufferGeometry, core: boolean) {
    const uv = geometry.getAttribute('uv')
    const shade = geometry.getAttribute('color')
    const color = core ? new THREE.Uint16BufferAttribute(new Uint16Array(3 * uv.count), 3, true) : undefined
    const surface = new THREE.Uint8BufferAttribute(new Uint8Array(4 * uv.count), 4, true)
    const rgb = new THREE.Color()
    for (let i = 0; i < uv.count; i++) {
        // The Blender export flips V relative to the generated palette.
        const v = core ? uv.getY(i) : 1 - uv.getY(i)
        const tile = Math.floor(uv.getX(i) * 4) + 4 * Math.floor(v * 4)
        const k = 4 * tile
        if (color) {
            rgb.fromArray(coreData.albedo, k)
                .multiplyScalar(1 / 255)
                .convertSRGBToLinear()
            color.setXYZ(i, rgb.r * shade.getX(i), rgb.g * shade.getY(i), rgb.b * shade.getZ(i))
        }
        const cloth = tile === 8 || tile === 9
        surface.setXYZW(i, coreData.orm[k + 1]! / 255, coreData.orm[k + 2]! / 255, cloth ? 1 : 0, 0)
    }
    if (color) geometry.setAttribute('color', color)
    geometry.setAttribute('guardSurface', surface)
}

export function animate(material: THREE.Material, poses: THREE.DataTexture, rigid = false) {
    if (poses.image.height > poseRows) throw new Error('Pose atlas exceeds packed row capacity')
    const palette = rigid && material instanceof THREE.MeshStandardMaterial
    const gait = poses.magFilter === THREE.LinearFilter
    const key = palette ? 'guard-palette' : rigid ? 'guard-rigid-depth' : 'guard-skinned'
    material.customProgramCacheKey = () => (gait ? key + '-gait' : key)
    material.onBeforeCompile = (shader) => {
        shader.uniforms.guardBones = { value: poses }
        shader.uniforms.guardScale = { value: METER }
        shader.vertexShader =
            (rigid ? '#define GUARD_RIGID\n' : '') +
            (gait ? '#define GUARD_GAIT\n' : '') +
            skinning +
            shader.vertexShader
                .replace('void main() {', `void main() { mat3x4 skinGuard = guardTransform(); ${bodyVariation}`)
                .replace(
                    '#include <beginnormal_vertex>',
                    'vec3 objectNormal = guardTurn() * ((vec4(normal, 0.0) * skinGuard) / buildScale);',
                )
                .replace(
                    '#include <begin_vertex>',
                    'vec3 transformed = guardRoot.xyz + guardScale * (guardTurn() * (buildScale * (vec4(position, 1.0) * skinGuard)));',
                )
        if (material instanceof THREE.MeshStandardMaterial) {
            shader.vertexShader =
                'attribute vec4 guardSurface;\n' +
                wearVarying +
                shader.vertexShader.replace('#include <color_vertex>', colourVariation)
            shader.fragmentShader = wearVarying + shader.fragmentShader.replace('#include <color_fragment>', wearFragment)
        }
        if (palette) {
            shader.vertexShader =
                'varying vec2 vGuardSurface;\n' +
                shader.vertexShader.replace('void main() {', 'void main() { vGuardSurface = guardSurface.xy;')
            shader.fragmentShader =
                'varying vec2 vGuardSurface;\n' +
                shader.fragmentShader
                    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vGuardSurface.x;')
                    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vGuardSurface.y;')
        }
    }
}

// Derive variants from the baked Blender clips once, never per instance.
// Rotate the whole chain around the animated shoulder or spine. Keep the
// original grip, shield, foot contacts and the timing of the base clip.
function guardVariants(source: Uint16Array, base: Header['clips'], bones: number) {
    const stride = bones * 12
    const CloseStrike = { start: source.length / stride, frames: base.Strike.frames }
    const HitRight = { start: CloseStrike.start + CloseStrike.frames + 1, frames: base.Hit.frames }
    const Rest = { start: HitRight.start + HitRight.frames + 1, frames: 11 }
    const Falls = { start: Rest.start + Rest.frames + 1, frames: fallRows - 1 }
    let rows = Falls.start + fallRows
    const armed = {} as Record<`Armed${Gait}`, Clip>
    for (const name of gaits) {
        armed[`Armed${name}`] = { start: rows, frames: base[name].frames }
        rows += base[name].frames + 1
    }
    const data = new Uint16Array(rows * stride)
    data.set(source)
    const matrix = new THREE.Matrix4()
    const read = (offset: number) => {
        for (let i = 0; i < 12; i++)
            matrix.elements[4 * (i % 4) + Math.floor(i / 4)] = THREE.DataUtils.fromHalfFloat(source[offset + i]!)
        return matrix
    }
    function write(offset: number) {
        for (let i = 0; i < 12; i++)
            data[offset + i] = THREE.DataUtils.toHalfFloat(matrix.elements[4 * (i % 4) + Math.floor(i / 4)]!)
    }
    // During repositioning keep the drawn sword and shield relative to
    // the moving chest. Preserve the exact stride, slope and cloth tracks.
    const guard = base.Strike.start * stride
    const inverse = read(guard + 2 * 12).clone().invert()
    const left = new THREE.Vector3(-0.246, 1.31, 0.105).applyMatrix4(read(guard + 8 * 12))
    const right = new THREE.Vector3(0.194, 1.31, -0.035).applyMatrix4(read(guard + 11 * 12))
    const shield = new THREE.Matrix4(), sword = new THREE.Matrix4()
    const pivot = new THREE.Vector3()
    function swingArm(turn: THREE.Matrix4, shoulder: THREE.Vector3, angle: number) {
        turn.makeRotationX(angle)
        turn.setPosition(pivot.copy(shoulder).applyMatrix4(turn).negate().add(shoulder))
    }
    for (const name of gaits) {
        const from = base[name]
        const to = armed[`Armed${name}`]
        const running = name.startsWith('Run')
        for (let frame = 0; frame <= from.frames; frame++) {
            const a = (from.start + frame) * stride
            const b = (to.start + frame) * stride
            data.set(source.subarray(a, a + stride), b)
            const torso = read(a + 2 * 12).clone().multiply(inverse)
            // Keep the raised shield clear of the knee. Both hands absorb
            // the stride without letting the blade slip out of the grip.
            const swing = Math.cos(2 * Math.PI * frame / from.frames + (running ? 0.24 : -0.16))
            swingArm(shield, left, (running ? -0.34 : 0) + 0.055 * swing)
            swingArm(sword, right, -(running ? 0.13 : 0.08) * swing)
            for (const bone of [8, 9, 10, 11, 12, 13, 20]) {
                read(guard + bone * 12)
                matrix.premultiply(bone <= 10 ? shield : sword)
                matrix.premultiply(torso)
                write(b + bone * 12)
            }
        }
    }
    function variant(from: Clip, to: Clip, first: number, pivot: THREE.Vector3, peak: number) {
        for (let frame = 0; frame <= from.frames; frame++) {
            const a = (from.start + frame) * stride,
                b = (to.start + frame) * stride
            data.set(source.subarray(a, a + stride), b)
            const u = frame <= peak ? frame / peak : (from.frames - frame) / (from.frames - peak)
            const weight = u * u * (3 - 2 * u)
            const center = pivot.clone().applyMatrix4(read(a + first * 12))
            const angles =
                first === 11
                    ? new THREE.Euler(0.39 * weight, -0.11 * weight, 0)
                    : new THREE.Euler(0, -0.38 * weight, 0.24 * weight)
            const rotation = new THREE.Matrix4().makeRotationFromEuler(angles)
            rotation.setPosition(center.clone().sub(center.clone().applyMatrix4(rotation)))
            for (let bone = first; bone < bones; bone++) {
                if (bone >= 14 && bone < 20) continue // Leave both legs planted.
                read(a + bone * 12).premultiply(rotation)
                write(b + bone * 12)
            }
        }
    }
    variant(base.Strike, CloseStrike, 11, new THREE.Vector3(0.194, 1.31, -0.035), 12)
    variant(base.Hit, HitRight, 2, new THREE.Vector3(-0.005, 0.95, 0), 8)
    // Keep the guard's authored breathing and planted legs. Turn the torso
    // about the spine, and lead the turn with the helmet at the neck.
    for (let i = 0; i <= Rest.frames; i++) {
        const { sway, look, lean, nod } = restingPose(i)
        const src = (base.Idle.start + Math.round(((i % 4) * base.Idle.frames) / 4)) * stride
        const dst = (Rest.start + i) * stride
        data.set(source.subarray(src, src + stride), dst)
        const pivot = (point: THREE.Vector3, angle: THREE.Euler) => {
            const turn = new THREE.Matrix4().makeRotationFromEuler(angle)
            return turn.setPosition(point.clone().sub(point.clone().applyMatrix4(turn)))
        }
        const torso = pivot(
            new THREE.Vector3(-0.005, 0.95, 0).applyMatrix4(read(src + 24)),
            new THREE.Euler(lean, look * 0.24, -sway * 0.06),
        )
        const head = pivot(
            new THREE.Vector3(-0.032, 1.39, 0.088).applyMatrix4(read(src + 36)),
            new THREE.Euler(nod, look, 0),
        )
        for (let j = 2; j <= 13; j++) {
            read(src + j * 12)
            if (j === 3 || j === 4) matrix.premultiply(head)
            matrix.premultiply(torso)
            write(dst + j * 12)
        }
    }
    bakeFalls(data, bones, 0, undefined, { Fall: base.Fall, Falls })
    return { data, clips: { ...base, ...armed, CloseStrike, HitRight, Rest, Falls } }
}

export function createGuardCore() {
    const binary = atob(coreData.data)
    const bytes = new ArrayBuffer(binary.length)
    const packed = new Uint8Array(bytes)
    for (let i = 0; i < packed.length; i++) packed[i] = binary.charCodeAt(i)
    const {
        geometry,
        header: { clips, bones, ranges },
        offset,
    } = unpack(bytes, true)
    const data = new Uint16Array(bytes, offset)
    const rows = data.length / (bones * 12)
    if (!Number.isInteger(rows) || Object.values(clips).some((c) => c.start + c.frames >= rows))
        throw new Error('Invalid guard poses')
    const variants = guardVariants(data, clips, bones)
    const poses = new THREE.DataTexture(
        variants.data,
        bones * 3,
        variants.data.length / (12 * bones),
        THREE.RGBAFormat,
        THREE.HalfFloatType,
    )
    poses.magFilter = poses.minFilter = THREE.LinearFilter
    poses.needsUpdate = true
    const material = new THREE.MeshStandardMaterial({ vertexColors: true })
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    animate(material, poses, true)
    animate(depth, poses)
    return {
        geometry,
        clips: variants.clips,
        poses,
        ranges,
        material,
        depth,
        dispose() {
            for (const resource of [geometry, poses, material, depth]) resource.dispose()
        },
    }
}

export type GuardCore = ReturnType<typeof createGuardCore>

export function guardModel(
    bytes: ArrayBuffer,
    albedo: THREE.Texture,
    normal: THREE.Texture,
    orm: THREE.Texture,
    core: GuardCore,
) {
    const {
        geometry,
        header: { indices, medium, shadow },
    } = unpack(bytes, false)
    for (const map of [albedo, normal, orm]) map.flipY = false
    albedo.colorSpace = THREE.SRGBColorSpace
    const material = new THREE.MeshStandardMaterial({
        map: albedo,
        normalMap: normal,
        normalScale: new THREE.Vector2(1, -1),
        metalness: 1,
        metalnessMap: orm,
        roughnessMap: orm,
        vertexColors: true,
    })
    const lighter = material.clone()
    lighter.normalMap = null
    animate(material, core.poses)
    animate(lighter, core.poses)
    return {
        geometry,
        material,
        lighter,
        ranges: [
            { start: 0, count: indices },
            { start: indices, count: medium },
            { start: indices + medium, count: shadow },
        ],
        dispose() {
            for (const resource of [geometry, material, lighter, albedo, normal, orm]) resource.dispose()
        },
    }
}

export async function loadGuard(core: GuardCore) {
    const root = '/assets/units/guard/'
    const loader = new THREE.TextureLoader().setPath(root)
    const results = await Promise.allSettled([
        fetch(root + 'guard.bin').then((response) => {
            if (!response.ok) throw new Error('Guard HTTP ' + response.status)
            return response.arrayBuffer()
        }),
        loader.loadAsync('Albedo.png'),
        loader.loadAsync('Normal.png'),
        loader.loadAsync('ORM.png'),
    ] as const)
    const [bytes, color, normal, orm] = results
    try {
        if (bytes.status === 'rejected') throw bytes.reason
        if (color.status === 'rejected') throw color.reason
        if (normal.status === 'rejected') throw normal.reason
        if (orm.status === 'rejected') throw orm.reason
        return guardModel(bytes.value, color.value, normal.value, orm.value, core)
    } catch (error) {
        for (const result of [color, normal, orm]) if (result.status === 'fulfilled') result.value.dispose()
        throw error
    }
}
