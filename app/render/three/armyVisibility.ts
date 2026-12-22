import * as THREE from 'three'
import { UNIT_LOD } from '../performance/lod'
import type { Soldier } from '../../types/game'

export interface ArmyView {
    camera: THREE.Camera
    light: THREE.DirectionalLight
    /** CSS pixels, so shadow quality does not depend on devicePixelRatio. */
    viewportHeight: number
    /** Receiver floor; the game's walkable surfaces are at or above zero. */
    shadowFloor?: number
    unitDistance?: number
    /** Enables the two shared close-up levels. The base rig is always available. */
    guardDetail?: boolean
    /** Reuse ground samples only while the surface is immutable. Omit for dynamic terrain. */
    surfaceKey?: object
}

export const ARMY_CELL_SIZE = 96
interface Cell {
    bounds: THREE.Box3
    frame: number
    screen: boolean
    shadow: boolean
    inside: boolean
    insideFar: boolean
    shadowHeight: number
}

// Allow for PCF taps, bilinear filtering and receiver offsets in world units.
function shadowPadding({ camera, mapSize, radius, normalBias, bias }: THREE.DirectionalLightShadow) {
    const width = (camera.right - camera.left) / camera.zoom
    const height = (camera.top - camera.bottom) / camera.zoom
    const taps = Math.abs(radius) * Math.max(width, height) / mapSize.x
    const filter = taps + Math.hypot(width / mapSize.x, height / mapSize.y)
    return Math.abs(normalBias) + Math.hypot(filter, Math.abs(bias) * (camera.far - camera.near))
}

/** Cells are only a broad phase; they never create extra draw calls. Includes corpses. */
export function createArmyVisibility() {
    const cells = new Map<number | string, Cell>()
    const membership: Cell[] = []
    let grounds = new Float64Array(0), centers = new Float64Array(0), radii = new Float64Array(0)
    let positions = new Float64Array(0)
    let surfaceKey: object | undefined, lastHeightAt: ((x: number, y: number) => number) | undefined
    const frustum = new THREE.Frustum(), projection = new THREE.Matrix4()
    const cameraPosition = new THREE.Vector3(), lightDirection = new THREE.Vector3(), target = new THREE.Vector3()
    const sphere = new THREE.Sphere(), swept = new THREE.Box3(), point = new THREE.Vector3()
    let enterDistance: number = UNIT_LOD.enter, exitDistance: number = UNIT_LOD.exit
    let nearestCell = Infinity
    let frame = 0, view: ArmyView | undefined, floor = 0
    const shadowState = new WeakMap<Soldier, { frame: number; enabled: boolean }>()
    const shadowPlanes = new THREE.Frustum()
    let padding = 0

    // For each camera plane, the maximum signed distance along a light ray
    // occurs either at its origin or where it reaches the receiver floor.
    // Pull the latter plane back to the caster, once per view rather than
    // projecting a box (including its empty corners) for every offscreen unit.
    function prepareShadowPlanes(light: THREE.DirectionalLight) {
        padding = shadowPadding(light.shadow)
        // The riverbed can be six units below the walkable water surface.
        const receiver = floor - 6
        for (let i = 0; i < frustum.planes.length; i++) {
            const plane = shadowPlanes.planes[i]!.copy(frustum.planes[i]!)
            const k = Math.max(0, plane.normal.dot(lightDirection) / -lightDirection.y)
            plane.normal.y += k
            plane.constant -= k * receiver
            // A horizontal clipping plane may project to a constant.
            if (plane.normal.lengthSq() > 1e-12) plane.normalize()
            else plane.setComponents(0, 0, 0, 0)
        }
    }

    const shadowIntersects = (bounds: THREE.Box3) => {
        if (!view?.light.castShadow) return false
        // Horizontal/upward light has no finite projection onto the floor: retain conservatively.
        if (lightDirection.y >= -1e-5) return true
        const length = Math.max(0, bounds.max.y - floor) / -lightDirection.y
        swept.copy(bounds)
        point.copy(bounds.min).addScaledVector(lightDirection, length); swept.expandByPoint(point)
        point.copy(bounds.max).addScaledVector(lightDirection, length); swept.expandByPoint(point)
        return frustum.intersectsBox(swept)
    }
    // For an entirely visible cell, bound both shadow entry tests by the
    // worst corner. Distance and camera depth can peak at different corners.
    function guaranteedShadowHeight(box: THREE.Box3, { camera, viewportHeight }: ArmyView) {
        const { min, max } = box
        const dx = Math.max(cameraPosition.x - min.x, max.x - cameraPosition.x)
        const dy = Math.max(cameraPosition.y - min.y, max.y - cameraPosition.y)
        const dz = Math.max(cameraPosition.z - min.z, max.z - cameraPosition.z)
        if (dx * dx + dy * dy + dz * dz > enterDistance * enterDistance) return Infinity
        const e = camera.matrixWorldInverse.elements
        const far = Math.max(-e[2]! * min.x, -e[2]! * max.x)
            + Math.max(-e[6]! * min.y, -e[6]! * max.y)
            + Math.max(-e[10]! * min.z, -e[10]! * max.z) - e[14]!
        const projection = camera.projectionMatrix.elements
        if (!(projection[5]! * viewportHeight > 0)) return Infinity
        const depth = projection[15] === 0 ? Math.max(1, far) : 1
        return 2 * depth * UNIT_LOD.enterPixels / (projection[5]! * viewportHeight)
    }
    const bounds = new THREE.Box3()

    return {
        prepare(soldiers: Soldier[], heightAt: (x: number, y: number) => number, time: number,
            radiusOf: (s: Soldier) => number, nextView?: ArmyView) {
            nearestCell = Infinity
            frame++; view = nextView; floor = nextView?.shadowFloor ?? 0
            enterDistance = UNIT_LOD.enter * (view?.unitDistance ?? 1)
            exitDistance = UNIT_LOD.exit * (view?.unitDistance ?? 1)
            // Cache by position, never by soldier ID. Check the previous count before
            // resizing so a removed slot cannot reappear with a stale sample.
            const reusable = view?.surfaceKey && view.surfaceKey === surfaceKey && heightAt === lastHeightAt
                && grounds.length >= soldiers.length ? membership.length : 0
            surfaceKey = view?.surfaceKey
            lastHeightAt = heightAt
            if (grounds.length < soldiers.length) {
                grounds = new Float64Array(soldiers.length * 2)
                centers = new Float64Array(soldiers.length * 2)
                radii = new Float64Array(soldiers.length * 2)
                positions = new Float64Array(grounds.length * 2)
            }
            membership.length = soldiers.length
            if (view) {
                view.camera.updateWorldMatrix(true, false)
                projection.multiplyMatrices(view.camera.projectionMatrix, view.camera.matrixWorldInverse)
                frustum.setFromProjectionMatrix(projection)
                cameraPosition.setFromMatrixPosition(view.camera.matrixWorld)
                view.light.getWorldPosition(lightDirection)
                view.light.target.getWorldPosition(target)
                lightDirection.subVectors(target, lightDirection).normalize()
                if (view.light.castShadow && lightDirection.y < -1e-5) prepareShadowPlanes(view.light)
            }
            for (let i = 0; i < soldiers.length; i++) {
                const s = soldiers[i]!
                if (i >= reusable || positions[2 * i] !== s.x || positions[2 * i + 1] !== s.y) {
                    grounds[i] = heightAt(s.x, s.y)
                    positions[2 * i] = s.x
                    positions[2 * i + 1] = s.y
                }
                const sink = s.state === 'dead' ? Math.max(0, time - s.deathTime - 5) * 2.2 : 0
                const y = grounds[i]! + .025 - sink
                centers[i] = y
                // -Infinity deathTime marks soldiers removed immediately by the simulation.
                if (!Number.isFinite(y) || !view) continue
                // Avoid allocating a string for every soldier on every frame.
                const x = Math.floor(s.x / ARMY_CELL_SIZE), z = Math.floor(s.y / ARMY_CELL_SIZE)
                const key = Math.abs(x) < 32768 && Math.abs(z) < 32768 ? x * 65536 + z : `${x},${z}`
                let cell = cells.get(key)
                if (!cell) {
                    cell = {
                        bounds: new THREE.Box3(), frame: 0, screen: false, shadow: false,
                        inside: false, insideFar: false, shadowHeight: Infinity,
                    }
                    cells.set(key, cell)
                }
                if (cell.frame !== frame) { cell.bounds.makeEmpty(); cell.frame = frame }
                membership[i] = cell
                const r = radiusOf(s)
                radii[i] = r
                point.set(s.x - r, y - r, s.y - r); cell.bounds.expandByPoint(point)
                point.set(s.x + r, y + r, s.y + r); cell.bounds.expandByPoint(point)
            }
            for (const [key, cell] of cells) {
                if (cell.frame !== frame) { cells.delete(key); continue }
                cell.screen = frustum.intersectsBox(cell.bounds)
                const distance = cell.bounds.distanceToPoint(cameraPosition)
                const tooFar = distance > exitDistance
                cell.shadow = !tooFar && shadowIntersects(cell.bounds)
                if (cell.screen || cell.shadow) nearestCell = Math.min(nearestCell, distance)
                cell.inside = cell.screen && frustum.planes.every(plane => {
                    const n = plane.normal, box = cell.bounds
                    point.set(n.x >= 0 ? box.min.x : box.max.x, n.y >= 0 ? box.min.y : box.max.y, n.z >= 0 ? box.min.z : box.max.z)
                    return plane.distanceToPoint(point) >= 0
                })
                cell.insideFar = cell.inside && (tooFar || !view?.light.castShadow)
                cell.shadowHeight = cell.inside && !cell.insideFar && view
                    ? guaranteedShadowHeight(cell.bounds, view) : Infinity
            }
        },
        ground(index: number) { return grounds[index]! },
        baseY(index: number) { return centers[index]! },
        get nearestCell() { return nearestCell },
        distanceSquared(center: THREE.Vector3) { return cameraPosition.distanceToSquared(center) },
        onScreen(center: THREE.Vector3, radius: number) { return frustum.intersectsSphere(sphere.set(center, radius)) },
        get cellCount() { return cells.size },
        /** 0: culled, 1: body only, 2: body and shadow, 3: offscreen shadow only. */
        classify(s: Soldier, index: number, height: number): 0 | 1 | 2 | 3 {
            const y = centers[index]!
            if (!Number.isFinite(y)) return 0
            if (!view) return 2
            const cell = membership[index]!
            if (!cell.screen && !cell.shadow) return 0
            if (cell.insideFar) return 1
            const state = shadowState.get(s)
            // Still advance each soldier's history for the next frame at
            // a cell edge or within the pixel/distance hysteresis band.
            let visible = cell.inside, shadow = height > cell.shadowHeight
            if (!shadow) {
                sphere.center.set(s.x, y, s.y); sphere.radius = radii[index]!
                visible ||= cell.screen && frustum.intersectsSphere(sphere)
                const previous = state?.frame === frame - 1 && state.enabled
                const distance = previous ? exitDistance : enterDistance
                const elements = view.camera.matrixWorldInverse.elements
                const depth = -(elements[2]! * s.x + elements[6]! * y + elements[10]! * s.y + elements[14]!)
                const perspective = view.camera.projectionMatrix.elements[15] === 0
                const pixels = height * view.camera.projectionMatrix.elements[5]! * view.viewportHeight
                    / (2 * (perspective ? Math.max(1, depth) : 1))
                shadow = view.light.castShadow && cameraPosition.distanceToSquared(sphere.center) <= distance * distance
                    && pixels >= (previous ? UNIT_LOD.exitPixels : UNIT_LOD.enterPixels)
            }
            if (state) { state.frame = frame; state.enabled = shadow }
            else shadowState.set(s, { frame, enabled: shadow })
            if (visible) return shadow ? 2 : 1
            if (!shadow || !cell.shadow) return 0
            if (lightDirection.y >= -1e-5) return 3
            sphere.radius += padding
            if (!shadowPlanes.intersectsSphere(sphere)) return 0
            // Retain the existing outer limit, including at low shadow resolutions.
            sphere.radius = radii[index]!
            return shadowIntersects(sphere.getBoundingBox(bounds)) ? 3 : 0
        },
    }
}
