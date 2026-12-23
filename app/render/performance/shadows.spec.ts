import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createShadowSchedule, createTreeCulling } from './shadows'

describe('shadow updates', () => {
    const setup = () => {
        const schedule = createShadowSchedule()
        const camera = new THREE.PerspectiveCamera(50, 1, 1, 5000)
        const sun = new THREE.DirectionalLight()
        const battle = {}
        const frame = (time: number, casters = 0, status = 'playing', changed = false, shadowChanged = false, overview = false) => {
            camera.updateMatrixWorld()
            schedule.update(camera, sun, battle, status, time, false, changed, casters, shadowChanged, overview)
            return sun.shadow.autoUpdate
        }
        return { schedule, camera, sun, frame }
    }
    it('reuses distant shadows while soldiers without shadows move; refreshes pennants and construction changes', () => {
        const { frame } = setup()
        expect(frame(0)).toBe(true)
        expect(frame(.01)).toBe(false)
        expect(frame(.05)).toBe(true)
        expect(frame(.06, 0, 'playing', true)).toBe(true)
        expect(frame(.07)).toBe(false)
        expect(frame(.08, 0, 'deploying')).toBe(true)
        expect(frame(.09, 0, 'deploying')).toBe(true)
    })
    it('refreshes moving casters every frame and removes their last shadow', () => {
        const { frame } = setup()
        expect(frame(0, 1)).toBe(true)
        expect(frame(.01, 1, 'playing', false, true)).toBe(true)
        expect(frame(.02)).toBe(true)
        expect(frame(.03)).toBe(false)
        expect(frame(.04, 4, 'paused')).toBe(true)
        expect(frame(.04, 4, 'paused')).toBe(false)
        expect(frame(.04, 4, 'paused', false, true)).toBe(true)
        expect(frame(.04, 4, 'playing')).toBe(true)
    })
    it('reuses the map with static casters until a pose, light, count or pennant changes', () => {
        const { frame, sun } = setup()
        expect(frame(0, 500)).toBe(true)
        expect(frame(.01, 500)).toBe(false)
        expect(frame(.02, 500, 'playing', false, true)).toBe(true)
        expect(frame(.03, 500)).toBe(false)
        expect(frame(.04, 499)).toBe(true)
        sun.position.x = 120
        expect(frame(.05, 499)).toBe(true)
        expect(frame(.06, 499)).toBe(false)
        expect(frame(.11, 499)).toBe(true)
    })
    it('defers at most one distant pose and flushes the last movement even if the army stops', () => {
        const { frame } = setup()
        const march = (t: number, moving = true) => frame(t, 1000, 'playing', false, moving, true)
        expect(march(0)).toBe(true)
        expect(march(.008)).toBe(false)
        expect(march(.016)).toBe(true)
        expect(march(.024)).toBe(false)
        expect(march(.032, false)).toBe(true)
        expect(march(.04, false)).toBe(false)
        expect(march(.06)).toBe(true)
        expect(march(.055)).toBe(true)
    })
    it('keeps overview camera, count, construction, pause and quality changes immediate', () => {
        const { frame, camera } = setup()
        frame(0, 1000)
        camera.position.x++
        expect(frame(.001, 1000, 'playing', false, true, true)).toBe(true)
        expect(frame(.002, 999, 'playing', false, true, true)).toBe(true)
        expect(frame(.003, 999, 'playing', true, true, true)).toBe(true)
        expect(frame(.004, 999, 'playing', false, true, false)).toBe(true)
        expect(frame(.005, 999, 'playing', false, true, true)).toBe(false)
        expect(frame(.005, 999, 'paused', false, false, true)).toBe(true)
        expect(frame(.005, 0, 'paused', false, false, true)).toBe(true)
    })
    it('only slows the distant pennant pass in overviews without casters', () => {
        const { frame } = setup()
        frame(0)
        expect(frame(.06, 0, 'playing', false, false, true)).toBe(false)
        expect(frame(.15, 0, 'playing', false, false, true)).toBe(true)
        expect(frame(.21)).toBe(true)
    })
    it('invalidates on camera, shadow origin, map and quality changes', () => {
        const { schedule, camera, sun, frame } = setup()
        frame(0)
        camera.position.x = 1e-10
        expect(frame(.001)).toBe(false)
        camera.rotateY(.5)
        expect(frame(.002)).toBe(true)
        camera.zoom = .6; camera.updateProjectionMatrix()
        expect(frame(.003)).toBe(true)
        sun.target.position.x = 80
        expect(frame(.004)).toBe(true)
        schedule.invalidate()
        expect(frame(.005)).toBe(true)
        sun.shadow.needsUpdate = true
        expect(frame(.006)).toBe(true)
    })
})

describe('woodland shadows', () => {
    it('keeps outside trees casting into view, culls unrelated chunks, and restores every level after a pan', () => {
        const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, .1, 500)
        camera.position.set(0, 200, 0)
        camera.up.set(0, 0, -1)
        camera.lookAt(0, 0, 0)
        camera.updateMatrixWorld()
        const chunk = (x: number) => ({
            box: new THREE.Box3(new THREE.Vector3(x, 0, 0), new THREE.Vector3(x + 1, 25, 1)),
            views: [new THREE.Group(), new THREE.Group()],
        })
        const a = chunk(-15), b = chunk(150)
        const light = new THREE.Vector3(-200, 750, 0)
        const cull = createTreeCulling([a, b])
        cull(camera, light)
        expect(a.views.every(v => v.visible)).toBe(true)
        expect(b.views.every(v => !v.visible)).toBe(true)
        camera.position.x = 150
        camera.updateMatrixWorld()
        cull(camera, light)
        expect(a.views.every(v => !v.visible)).toBe(true)
        expect(b.views.every(v => v.visible)).toBe(true)
        cull(camera, new THREE.Vector3(0, 0, 0))
        expect(a.views.every(v => v.visible)).toBe(true)
    })
})
