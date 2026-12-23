import * as THREE from 'three'

/** Reuse only the depth pass. A distant army can skip one refresh, but
 * flush a deferred pose even if the troops stop on the next frame. */
export function createShadowSchedule() {
    const view = new THREE.Matrix4(), projection = new THREE.Matrix4(), target = new THREE.Vector3(), light = new THREE.Vector3()
    let previousBattle: object | undefined, previousStatus = '', previousReveal = false
    let lastTime = -Infinity, previousCount = 0, deferred = false
    return {
        invalidate() { previousBattle = undefined },
        update(camera: THREE.Camera, sun: THREE.DirectionalLight, battle: object, status: string,
            time: number, reveal: boolean, sitesChanged: boolean, casters: number, shadowChanged: boolean, overview = false) {
            const moved = previousBattle !== battle || !projection.equals(camera.projectionMatrix)
                || !target.equals(sun.target.position) || !light.equals(sun.position)
                || view.elements.some((v, i) => Math.abs(v - camera.matrixWorld.elements[i]!) > 1e-8)
            const dynamic = status !== 'paused' && status !== 'playing'
            const elapsed = time - lastTime
            // Never defer fast motion, a clock jump, or an invalidation. At normal
            // speed the skipped pose is at most 1/60 animation second old.
            const delayPose = overview && status === 'playing' && elapsed > 0 && elapsed <= 1 / 60
            const pennantInterval = overview && !casters ? .15 : .05
            const refresh = moved || sitesChanged || status !== previousStatus || previousReveal !== reveal
                || dynamic || deferred || (shadowChanged && !delayPose) || casters !== previousCount || sun.shadow.needsUpdate
                || (status !== 'paused' && (elapsed >= pennantInterval || elapsed < 0))
            deferred = !refresh && shadowChanged
            sun.shadow.autoUpdate = refresh
            if (refresh) {
                previousBattle = battle; previousStatus = status; previousReveal = reveal
                previousCount = casters; lastTime = time
                if (moved) {
                    view.copy(camera.matrixWorld); projection.copy(camera.projectionMatrix)
                    target.copy(sun.target.position)
                    light.copy(sun.position)
                }
            }
            return moved
        },
    }
}

/** The forest is in world coordinates. A tree outside the picture can still cast
 * onto the visible ground. Sweep its padded chunk bounds down to the receiver floor. */
export function createTreeCulling(chunks: { box: THREE.Box3; views: THREE.Group[] }[]) {
    const frustum = new THREE.Frustum(), matrix = new THREE.Matrix4(), swept = new THREE.Box3()
    const shift = new THREE.Vector3()
    return (camera: THREE.Camera, sunOffset: THREE.Vector3) => {
        frustum.setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
        for (const { box, views } of chunks) {
            swept.copy(box)
            if (sunOffset.y > 0) {
                shift.copy(sunOffset).multiplyScalar(-Math.max(0, box.max.y + 32) / sunOffset.y)
                swept.min.x += Math.min(0, shift.x); swept.max.x += Math.max(0, shift.x)
                swept.min.z += Math.min(0, shift.z); swept.max.z += Math.max(0, shift.z)
                swept.min.y = Math.min(box.min.y, -32)
            }
            const visible = sunOffset.y <= 0 || frustum.intersectsBox(swept)
            for (const view of views) view.visible = visible
        }
    }
}
