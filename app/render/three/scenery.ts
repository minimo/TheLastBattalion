import * as THREE from 'three'
import { TREE_CLEARANCE, type TrailOffset } from './forestFloor'
import { detailLevel, grassDensity, LOD } from '../performance/lod'
import { PLAYABLE_MAX, PLAYABLE_MIN } from '../../game/playableArea'
import { createMulberry32, hashString } from '../../game/random'
import { WORLD_SCALE as S } from '../../game/constants'
import { TERRAIN_CENTER, createLandscape } from './landscape'
import type { MapTheme } from './mapTheme'
import { createUndergrowth } from './undergrowth'
import { applySurfaceSnow, applyPlantSnow } from './snowCover'

/** 岩に雪が積もる順番（枯れ木の中での高さと同じ尺度。根元 0 〜 梢 1）。 */
const ROCK_SNOW_PLACE = .6

export function createScenery(grid: number[][], reserved: (x: number, y: number) => boolean, landscape: ReturnType<typeof createLandscape>, heightAt: (x: number, y: number) => number, theme: MapTheme, trail?: TrailOffset) {
    const random = createMulberry32(hashString(JSON.stringify(grid)) ^ 7834)
    const trees: { x: number; z: number; h: number; scale: number }[] = []
    const rocks: { x: number; y: number; h: number; size: number }[] = []
    const grass: { x: number; y: number; h: number; size: number }[] = []
    // 戦場が広いほど、同じ密度になるよう数を増やす。
    const area = S * S, half = 1175 * S
    for (let i = 0; i < 9000 * area; i++) {
        const x = TERRAIN_CENTER - half + random() * half * 2, y = TERRAIN_CENTER - half + random() * half * 2
        const h = heightAt(x, y), outside = landscape.distanceOutside(x, y)
        if (h < 5 || reserved(x, y)) continue
        const slope = Math.hypot(heightAt(x + 3, y) - heightAt(x - 3, y), heightAt(x, y + 3) - heightAt(x, y - 3)) / 6
        if (slope > .85) continue
        const patch = landscape.noise(x * .011, y * .011)
        const verge = trail ? Math.abs(trail(x, y)) : Infinity
        const inPlayable = x > PLAYABLE_MIN && x < PLAYABLE_MAX && y > PLAYABLE_MIN && y < PLAYABLE_MAX
        if (verge >= TREE_CLEARANCE && outside > 4 && outside < 650 * S && patch > .1 && !(theme.trees.style === 'woodland' && inPlayable) && trees.length < theme.trees.outsideCount * area) trees.push({ x, z: y, h: h - .5, scale: .85 + random() * .7 })
        if (verge > 16 && h > theme.rocks.above && patch < -.3 && rocks.length < theme.rocks.count * area) rocks.push({ x, y, h, size: (outside > 100 ? 5 : 1.8) + random() * (outside > 100 ? 12 : 3) })
        if (h < 100 && outside < 350 * S && grass.length < theme.grass.count * area) {
            const size = .6 + random() * 1.2
            if (verge > 9) grass.push({ x, y, h, size: size * (.82 + patch * .42) })
        }
    }
    const group = new THREE.Group()
    const stone = (detail: number) => {
        const geometry = new THREE.IcosahedronGeometry(1, detail)
        const position = geometry.getAttribute('position')
        const tint = new THREE.Uint8BufferAttribute(new Uint8Array(position.count * 3), 3, true)
        for (let i = 0; i < position.count; i++) {
            const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
            const grain = landscape.noise(x * 3 + y, z * 3)
            const displacement = 1 + grain * .14
            // 斜めに欠けた天面と、土に埋まる暗い裾。両段階で同じ変形を使う。
            const top = Math.min(y * displacement, .62 + .24 * x - .12 * z)
            position.setXYZ(i, x * displacement, top, z * displacement)
            const value = .74 + .19 * top + .1 * grain
            tint.setXYZ(i, value, value * .98, value * .94)
        }
        geometry.setAttribute('color', tint)
        geometry.computeVertexNormals()
        return geometry
    }
    const near = stone(1), far = stone(0)
    const rockMaterial = new THREE.MeshStandardMaterial({ color: 0x87877e, roughness: .94, vertexColors: true })
    // 石の表面の標高から積雪を計算し、全区画で同じ形を共有する。
    applySurfaceSnow(rockMaterial, ROCK_SNOW_PLACE)
    const dummy = new THREE.Object3D(), color = new THREE.Color()
    const chunks = new Map<string, number[]>()
    for (const [i, r] of rocks.entries()) {
        const key = Math.floor(r.x / 1024) + ',' + Math.floor(r.y / 1024)
        if (!chunks.has(key)) chunks.set(key, [])
        chunks.get(key)!.push(i)
    }
    // 乱数を消費する順番は区画分けに依存させない。
    const slots: { mesh: THREE.InstancedMesh; index: number }[] = []
    const rockMeshes = [...chunks.values()].map(members => {
        const mesh = new THREE.InstancedMesh(near, rockMaterial, members.length)
        mesh.castShadow = mesh.receiveShadow = true
        mesh.matrixAutoUpdate = false
        const box = new THREE.Box3()
        members.forEach((i, index) => {
            slots[i] = { mesh, index }
            const r = rocks[i]!
            box.expandByPoint(dummy.position.set(r.x, r.h + r.size * .2, r.y))
        })
        // 両段階の変形と回転を含む最大半径。
        box.expandByScalar(20)
        mesh.boundingSphere = box.getBoundingSphere(new THREE.Sphere())
        group.add(mesh)
        return { mesh, box }
    })
    rocks.forEach((r, i) => {
        const { mesh, index } = slots[i]!
        dummy.position.set(r.x, r.h + r.size * .2, r.y)
        dummy.rotation.set(random() * .4, random() * 6, random() * .4)
        dummy.scale.set(r.size, r.size * .6, r.size * .8)
        dummy.updateMatrix(); mesh.setMatrixAt(index, dummy.matrix)
        mesh.setColorAt(index, color.setHSL(theme.rocks.hue, theme.rocks.saturation, theme.rocks.lightness + random() * .25))
    })
    const nearGrass = theme.trees.style === 'woodland' || theme.trees.style === 'broadleaf'
        ? createUndergrowth(heightAt, reserved, landscape.noise, trail) : undefined
    if (nearGrass) group.add(nearGrass.group)
    const grassGeometry = new THREE.BufferGeometry()
    grassGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-.34, -.12, 0, -.48, 2, .25, .26, -.12, 0, 0, -.12, -.32, .54, 1.42, -.32, 0, -.12, .32], 3))
    const root = [.36, .43, .28]
    grassGeometry.setAttribute('color', new THREE.Float32BufferAttribute([...root, 1.34, 1.26, .87, ...root, ...root, 1.08, 1.12, .73, ...root], 3))
    grassGeometry.computeVertexNormals()
    const grassMaterial = new THREE.MeshLambertMaterial({ color: theme.grass.color, side: THREE.DoubleSide, vertexColors: true })
    // 雪が降り続くと、穂先から白くなる（草の高さは 0〜2）。
    applyPlantSnow(grassMaterial, 0, 2)
    const grassMesh = new THREE.InstancedMesh(grassGeometry, grassMaterial, grass.length)
    grass.forEach((g, i) => {
        dummy.position.set(g.x, g.h, g.y); dummy.rotation.set(0, random() * 6, 0); dummy.scale.setScalar(nearGrass ? g.size * .54 : g.size)
        dummy.updateMatrix(); grassMesh.setMatrixAt(i, dummy.matrix)
    })
    // 最大本数で境界を確定し、画質を上げた後も正しく画面内判定する。
    grassMesh.computeBoundingSphere()
    group.add(grassMesh)
    return { group, trees,
        update(camera: THREE.Vector3, scale: number, density: number) {
            nearGrass?.update(camera, scale, density)
            grassMesh.count = Math.floor(grass.length * grassDensity(camera.y, scale, density))
            grassMesh.visible = grassMesh.count > 0
            for (const { mesh, box } of rockMeshes) {
                mesh.geometry = detailLevel(LOD.rock, box.distanceToPoint(camera), mesh.geometry === near ? 0 : 1, scale) === 0 ? near : far
            }
        },
        destroy() {
            nearGrass?.destroy()
            rockMeshes.forEach(({ mesh }) => mesh.dispose())
            near.dispose(); far.dispose(); rockMaterial.dispose()
            grassMesh.dispose(); grassGeometry.dispose(); grassMaterial.dispose()
        },
    }
}
