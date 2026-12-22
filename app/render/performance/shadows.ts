import * as THREE from 'three'

/** Reuse the depth map if only the distant camp pennants are moving.
 * Their visible cloth still animates every frame. Never defer the last
 * update after an army or arrow leaves the shadow map. */
export function createShadowSchedule() {
    const view = new THREE.Matrix4(), projection = new THREE.Matrix4(), target = new THREE.Vector3(), light = new THREE.Vector3()
    let previousBattle: object | undefined, previousStatus = '', previousReveal = false
    let lastTime = -Infinity, previousCount = 0
    return {
        invalidate() { previousBattle = undefined },
        update(camera: THREE.Camera, sun: THREE.DirectionalLight, battle: object, status: string,
            time: number, reveal: boolean, sitesChanged: boolean, casters: number, shadowChanged: boolean) {
            const moved = previousBattle !== battle || !projection.equals(camera.projectionMatrix)
                || !target.equals(sun.target.position) || !light.equals(sun.position)
                || view.elements.some((v, i) => Math.abs(v - camera.matrixWorld.elements[i]!) > 1e-8)
            // Only actual caster changes invalidate a stationary army. Distant
            // pennants keep their existing cadence while the simulation runs.
            const dynamic = status !== 'paused' && status !== 'playing'
            const refresh = moved || sitesChanged || status !== previousStatus || previousReveal !== reveal
                || dynamic || shadowChanged || casters !== previousCount || sun.shadow.needsUpdate
                || (status !== 'paused' && (time - lastTime >= .05 || time < lastTime))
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
