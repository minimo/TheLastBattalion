import * as THREE from 'three'
import type { TrailOffset } from './forestFloor'
import { createMulberry32 } from '../../game/random'
import { applyPlantSnow, applySurfaceSnow } from './snowCover'

/** 細い葉を放射状に広げる。根元は暗く、外側の葉ほど短く寝かせる。 */
function tuft() {
    const random = createMulberry32(329)
    const positions: number[] = [], colors: number[] = []
    for (let i = 0; i < 22; i++) {
        const a = i * 2.4, x = Math.cos(a), z = Math.sin(a), r = Math.sqrt(random())
        const h = (1.65 - .85 * r) * (.65 + .6 * random()), w = .032 + random() * .042
        const reach = r * (1.08 + random() * .84)
        const ax = x * r * .75, az = z * r * .75
        const light = .59 + random() * .57
        positions.push(ax - w * z, -.19, az + w * x, x * reach + .32, h, z * reach, ax + w * z, -.19, az - w * x)
        colors.push(.17, .2, .09, light * 1.23, light * 1.18, light * .8, .29, .32, .17)
    }
    return plantGeometry(positions, colors)
}

function plantGeometry(positions: number[], colors: number[]) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    geometry.computeVertexNormals()
    return geometry
}

/** シダの中軸と、そこから左右に分かれる羽片。外側の葉ほど大きく弓なりに垂れる。 */
function fern() {
    const positions: number[] = [], colors: number[] = []
    for (let i = 0; i < 8; i++) {
        const angle = i * 2.4, x = Math.cos(angle), z = Math.sin(angle)
        const spread = .5 + .24 * i
        const vertex = (t: number, side: number) => {
            const height = t * (3.6 - t * (.6 + spread * .87)) - .08
            positions.push(x * spread * t - z * side, height - Math.abs(side) * .44, z * spread * t + x * side)
            const light = .3 + .65 * t + .33 * Math.abs(side)
            colors.push(light * .9, light, light * .66)
        }
        for (let k = 0; k < 10; k++) {
            const t = k / 10
            vertex(t, -.027); vertex(t, .027); vertex(t + .16, 0)
            if (k < 2) continue
            const width = .44 * Math.sin(t * 3.14)
            for (const sign of [-1, 1]) {
                vertex(t, 0); vertex(t + .087, 0); vertex(t + .13, sign * width)
            }
        }
    }
    return plantGeometry(positions, colors)
}

const SIDE = 32, RINGS = 3, SAMPLES = 320
const CAPACITY = (RINGS * 2 + 1) ** 2 * SAMPLES

/** カメラ近傍だけに草と小石を敷く。区画の乱数は位置に固定し、移動で新しく入った列だけ地面を調べる。 */
export function createUndergrowth(heightAt: (x: number, z: number) => number, reserved: (x: number, z: number) => boolean,
    noise: (x: number, z: number) => number, trail?: TrailOffset) {
    const group = new THREE.Group()
    const reach = { value: 94 }
    const batch = (geometry: THREE.BufferGeometry, capacity: number, height: number) => {
        const mat = new THREE.MeshLambertMaterial({ side: height ? THREE.DoubleSide : THREE.FrontSide, vertexColors: true })
        mat.customProgramCacheKey = () => 'undergrowth-' + height
        mat.onBeforeCompile = shader => {
            shader.uniforms.grassReach = reach
            shader.vertexShader = 'uniform float grassReach;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
                #include <begin_vertex>
                float range = distance(cameraPosition, instanceMatrix[3].xyz);
                transformed *= 1. - smoothstep(.61 * grassReach, grassReach, range);`)
        }
        if (height) applyPlantSnow(mat, 0, height)
        else applySurfaceSnow(mat)
        const mesh = new THREE.InstancedMesh(geometry, mat, capacity)
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(mesh.count * 3), 3).setUsage(THREE.DynamicDrawUsage)
        mesh.count = 0
        mesh.receiveShadow = true
        mesh.frustumCulled = false
        group.add(mesh)
        return mesh
    }
    const blades = batch(tuft(), CAPACITY, 1.65)
    const ferns = batch(fern(), CAPACITY / 80, 2.6)
    const stone = new THREE.IcosahedronGeometry(1, 0)
    const p = stone.getAttribute('position'), tint = []
    for (let i = 0; i < p.count; i++) {
        const t = .52 + p.getY(i) * .45
        tint.push(t, t, t)
    }
    stone.setAttribute('color', new THREE.Float32BufferAttribute(tint, 3))
    const stones = batch(stone, CAPACITY / 10, 0)
    const dummy = new THREE.Object3D(), color = new THREE.Color()
    const straw = new THREE.Color(0xb6a06a)
    const sample = (i: number, j: number) => {
        const random = createMulberry32(Math.imul(i, 73856093) ^ Math.imul(j, 19349663))
        const plants: number[] = [], pebbles: number[] = [], fronds: number[] = []
        for (let k = 0; k < SAMPLES; k++) {
            const x = (i + random()) * SIDE, z = (j + random()) * SIDE
            const rock = k % 10 === 0, frond = k % 80 === 1
            const patch = noise(x * .049, z * .049) + noise(x * .19, z * .19) * .38
            const verge = trail ? Math.abs(trail(x, z)) : Infinity
            if (frond && (patch < .18 || verge < 10)) continue
            if (!rock && (verge < 8.3 + patch || patch < -.48 || random() > .8 + .53 * patch)) continue
            if (rock && random() > (verge < 8 ? .6 : .21)) continue
            const y = heightAt(x, z)
            if (y < 4 || y > 115 || reserved(x, z)) continue
            if (Math.abs(heightAt(x + 1, z) - y) > .6 || Math.abs(heightAt(x, z + 1) - y) > .6) continue
            const size = rock ? .09 + .46 * random() ** 3 : (.68 + random() * .85) * (1 + .29 * patch)
            dummy.position.set(x, y, z)
            dummy.rotation.set(0, random() * 6.28, 0)
            dummy.scale.set(size, rock ? size * .57 : size, rock ? size * .72 : size)
            dummy.updateMatrix()
            if (frond) color.setHex(0x689635).multiplyScalar(.66 + random() * .62)
            else if (rock) color.setHex(0x635544).multiplyScalar(.44 + random())
            else color.setHex(0x677b43).lerp(straw, Math.max(0, random() * .73 - patch * .36)).multiplyScalar(.48 + random() * .54)
            const buffer = rock ? pebbles : frond ? fronds : plants
            dummy.matrix.toArray(buffer, buffer.length)
            color.toArray(buffer, buffer.length)
        }
        return { plants, pebbles, fronds }
    }
    const chunks = new Map<string, ReturnType<typeof sample>>()
    let lastX = Infinity, lastZ = Infinity, lastDensity = -1
    return { group,
        update(camera: THREE.Vector3, scale: number, density: number) {
            reach.value = Math.min(94, 90 * scale)
            group.visible = density > 0 && camera.y < 115 + reach.value
            if (!group.visible) return
            const x = Math.floor(camera.x / SIDE), z = Math.floor(camera.z / SIDE)
            if (x === lastX && z === lastZ && density === lastDensity) return
            lastX = x; lastZ = z; lastDensity = density
            const old = new Set(chunks.keys())
            blades.count = stones.count = ferns.count = 0
            const append = (mesh: THREE.InstancedMesh, data: number[]) => {
                // 1株につき変換行列16要素、色3要素。
                const count = Math.round(data.length / 19 * density)
                for (let n = 0; n < count; n++) {
                    const id = mesh.count++
                    for (let k = 0; k < 16; k++) mesh.instanceMatrix.array[id * 16 + k] = data[n * 19 + k]!
                    for (let k = 0; k < 3; k++) mesh.instanceColor!.array[id * 3 + k] = data[n * 19 + 16 + k]!
                }
            }
            for (let i = x - RINGS; i <= x + RINGS; i++) for (let j = z - RINGS; j <= z + RINGS; j++) {
                const key = i + ',' + j
                const chunk = chunks.get(key) ?? sample(i, j)
                chunks.set(key, chunk); old.delete(key)
                append(blades, chunk.plants); append(stones, chunk.pebbles); append(ferns, chunk.fronds)
            }
            old.forEach(key => chunks.delete(key))
            for (const mesh of [blades, stones, ferns]) {
                for (const attribute of [mesh.instanceMatrix, mesh.instanceColor!]) {
                    attribute.clearUpdateRanges()
                    attribute.addUpdateRange(0, mesh.count * attribute.itemSize)
                    attribute.needsUpdate = true
                }
            }
        },
        destroy() {
            chunks.clear()
            for (const mesh of [blades, stones, ferns]) {
                mesh.dispose(); mesh.geometry.dispose(); mesh.material.dispose()
            }
        },
    }
}
