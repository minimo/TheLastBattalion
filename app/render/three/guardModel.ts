import * as THREE from 'three'
import { METER } from '../../game/dimensions'
import coreData from './assets/guardCore.json'

interface Clip {
    start: number
    frames: number
}
type Motion = 'Idle' | 'Walk' | 'Run' | 'Strike' | 'Block' | 'Hit' | 'Fall' | 'WalkUp' | 'WalkDown' | 'RunUp' | 'RunDown'
export type GuardClips = Record<Motion, Clip>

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
    clips: GuardClips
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
    return { header, geometry, offset: offset + index.byteLength }
}
// Three columns of a mat3x4 store the transposed affine transform. Each vertex
// uses at most two bones. The second pose is only needed on a slope.
const skinning = /* glsl */ `
uniform highp sampler2D guardBones;
uniform float guardScale;
attribute vec3 guardJoints;
attribute vec4 guardPose;
attribute vec4 guardRoot;
mat3 guardTurn() {
    float c = guardRoot.w, s = guardPose.w;
    return mat3(c,0.,-s, 0.,1.,0., s,0.,c);
}
mat3x4 guardBone(int bone, int row) {
    ivec2 p = ivec2(bone * 3, row);
    return mat3x4(texelFetch(guardBones, p, 0),
                  texelFetchOffset(guardBones, p, 0, ivec2(1, 0)),
                  texelFetchOffset(guardBones, p, 0, ivec2(2, 0)));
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
    mat3x4 a = guardFrame(int(guardPose.x));
    if (guardPose.z == 0.0) return a;
    return a + (guardFrame(int(guardPose.y)) - a) * guardPose.z;
}
`

// Every triangle of the built-in meshes lies on one palette tile. Resolve
// the tile once per vertex, keeping the standard physical lighting model.
function applyPalette(geometry: THREE.BufferGeometry) {
    const uv = geometry.getAttribute('uv')
    const shade = geometry.getAttribute('color')
    const color = new THREE.Uint16BufferAttribute(new Uint16Array(3 * uv.count), 3, true)
    const surface = new THREE.Uint8BufferAttribute(new Uint8Array(2 * uv.count), 2, true)
    const rgb = new THREE.Color()
    for (let i = 0; i < uv.count; i++) {
        const tile = Math.floor(uv.getX(i) * 4) + 4 * Math.floor(uv.getY(i) * 4)
        const k = 4 * tile
        rgb.fromArray(coreData.albedo, k)
            .multiplyScalar(1 / 255)
            .convertSRGBToLinear()
        color.setXYZ(i, rgb.r * shade.getX(i), rgb.g * shade.getY(i), rgb.b * shade.getZ(i))
        surface.setXY(i, coreData.orm[k + 1]! / 255, coreData.orm[k + 2]! / 255)
    }
    geometry.setAttribute('color', color)
    geometry.setAttribute('guardSurface', surface)
}

export function animate(material: THREE.Material, poses: THREE.DataTexture, palette = false) {
    material.customProgramCacheKey = () => (palette ? 'guard-palette' : 'guard-skinned')
    material.onBeforeCompile = (shader) => {
        shader.uniforms.guardBones = { value: poses }
        shader.uniforms.guardScale = { value: METER }
        shader.vertexShader =
            skinning +
            shader.vertexShader
                .replace('void main() {', 'void main() { mat3x4 skinGuard = guardTransform();')
                .replace(
                    '#include <beginnormal_vertex>',
                    'vec3 objectNormal = guardTurn() * (vec4(normal, 0.0) * skinGuard);',
                )
                .replace(
                    '#include <begin_vertex>',
                    'vec3 transformed = guardRoot.xyz + guardScale * (guardTurn() * (vec4(position, 1.0) * skinGuard));',
                )
        if (palette) {
            shader.vertexShader =
                '#define GUARD_RIGID\nattribute vec2 guardSurface; varying vec2 vGuardSurface;\n' +
                shader.vertexShader.replace('void main() {', 'void main() { vGuardSurface = guardSurface;')
            shader.fragmentShader =
                'varying vec2 vGuardSurface;\n' +
                shader.fragmentShader
                    .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vGuardSurface.x;')
                    .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vGuardSurface.y;')
        }
    }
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
    const poses = new THREE.DataTexture(data, bones * 3, rows, THREE.RGBAFormat, THREE.HalfFloatType)
    poses.needsUpdate = true
    applyPalette(geometry)
    const material = new THREE.MeshStandardMaterial({ vertexColors: true })
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
    animate(material, poses, true)
    animate(depth, poses)
    return {
        geometry,
        clips,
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
