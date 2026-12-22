import * as T from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Army, Soldier, UnitType } from '../../types/game'
import { createTroopRenderer } from './troopRenderer'
import { createArmyVisibility, type ArmyView } from './armyVisibility'
import { createUnitMaterial } from './unitMaterial'
import { createGuardCore } from './guardModel'
import { rigs, type TroopRig } from './troopRig'
import { strideLength } from './troopGait'
import { METER } from '../../game/dimensions'

export type ViewerMotion = 'idle' | 'ready' | 'walk' | 'run' | 'attack' | 'hit' | 'death'
export type ViewerLod = 'auto' | 0 | 1 | 2 | 3 | 4

export interface ViewerSettings {
    owner: Army
    type: UnitType
    motion: ViewerMotion
    lod: ViewerLod
    /** 兵士ID。体格・配色・歩調の個体差を決める。 */
    id: number
    /** 弓の仰角（ラジアン、0〜0.55）。 */
    aim: number
}

export interface ViewerFrame {
    /** 1周期のうちの進行度（0〜1）。 */
    progress: number
    /** 1周期の長さ（秒）。 */
    cycle: number
    /** 実際に描いたLOD。 */
    level: number
    triangles: number
    phase: string
}

const flat = () => 0
/** 戦場と同じ速さ（px/秒）。走行の判定は歩行速度の2乗が徒歩100・騎乗169を超えたとき。 */
const SPEED = { foot: { walk: 6, run: 15 }, rider: { walk: 9, run: 20 } }
/** 固定LODを選ぶときの判定用カメラの距離（背丈に対する倍率）。 */
const LOD_DISTANCE = [28, 46, 88, 196, 610]
const WINDUP = 0.2
const SWING = 0.45
const BOW_SWING = 0.7

const isGuard = (rig: TroopRig) => rig.id < 0
export const canAttack = (owner: Army, type: UnitType) => {
    const rig = rigs[owner][type]
    return !rig.pack && type !== 'scout'
}
export const canReady = (owner: Army, type: UnitType) => isGuard(rigs[owner][type]) || rigs[owner][type].bow

export function createModelViewer(canvas: HTMLCanvasElement) {
    const renderer = new T.WebGLRenderer({ canvas, antialias: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = T.PCFShadowMap
    const scene = new T.Scene()
    scene.background = new T.Color(0xc8c5bb)
    const room = new RoomEnvironment()
    const pmrem = new T.PMREMGenerator(renderer)
    scene.environment = pmrem.fromScene(room, 0.04).texture
    room.dispose()
    pmrem.dispose()
    scene.environmentIntensity = 0.5
    const light = new T.DirectionalLight(0xffebd1, 3.1)
    light.position.set(-13, 21, 12)
    light.castShadow = true
    light.shadow.mapSize.setScalar(2048)
    Object.assign(light.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 0.1, far: 70 })
    light.shadow.normalBias = 0.015
    light.shadow.bias = -0.00015
    const floor = new T.Mesh(new T.PlaneGeometry(600, 600), new T.MeshStandardMaterial({ color: 0x8f9087, roughness: 1 }))
    floor.rotation.x = -Math.PI / 2
    floor.receiveShadow = true
    // 1マス = 1px = 25cm。歩行・走行では地面を流して足の滑りを確かめる。
    const grid = new T.GridHelper(240, 240, 0x81837c, 0x81837c)
    grid.position.y = 0.008
    const gridMaterial = grid.material as T.Material
    gridMaterial.transparent = true
    gridMaterial.opacity = 0.44
    const group = new T.Group()
    scene.add(group, light, new T.HemisphereLight(0xdceaff, 0x796c5b, 1.85), floor, grid)

    const camera = new T.PerspectiveCamera(34, 1, 0.1, 2000)
    const controls = new OrbitControls(camera, canvas)
    controls.maxPolarAngle = Math.PI / 2 - 0.01
    controls.enableDamping = true

    const { material, disposeTextures } = createUnitMaterial()
    const army = createTroopRenderer(group, undefined, material)
    const visibility = createArmyVisibility()
    const selector = new T.PerspectiveCamera(42, 1, 1, 5000)
    const fixedView: ArmyView = { camera: selector, light, viewportHeight: 720, guardDetail: true }
    const autoView: ArmyView = { camera, light, viewportHeight: 720, guardDetail: true }
    const core = createGuardCore()
    const clips = core.clips
    core.dispose()

    let settings: ViewerSettings = { owner: 'player', type: 'infantry', motion: 'walk', lod: 'auto', id: 1, aim: 0.19 }
    let clock = 0

    function cycleOf(rig: TroopRig, motion: ViewerMotion) {
        const guard = isGuard(rig)
        const speeds = rig.rider ? SPEED.rider : SPEED.foot
        switch (motion) {
            case 'walk':
            case 'run':
                return strideLength(rig.rider, motion === 'run', rig.scale) / speeds[motion]
            case 'idle':
                return guard ? clips.Idle.frames / 60 : 2
            case 'ready':
                return guard ? clips.Block.frames / 60 : 1
            case 'attack':
                return rig.bow ? BOW_SWING + 0.3 : WINDUP + SWING + 0.35
            case 'hit':
                return 1
            case 'death':
                return (guard ? clips.Fall.frames / 60 : 0.8) + 1.4
        }
    }

    function soldier(rig: TroopRig): Soldier {
        return {
            id: settings.id,
            owner: settings.owner,
            type: settings.type,
            squadId: 0,
            slot: 0,
            x: 0,
            y: 0,
            hp: 100,
            maxHp: 100,
            state: 'hold',
            heading: 0,
            moving: false,
            path: [],
            pathIndex: 0,
            pathGoal: '',
            targetId: -1,
            thinkTimer: 0,
            attackTimer: 1,
            swing: 0,
            runTime: 0,
            fleeTimer: 0,
            courage: 1,
            elapsedTime: 0,
            deathTime: 0,
            stuckTime: 0,
            detour: 0,
            lane: 0,
            routeDirect: true,
            vx: 0,
            vy: 0,
            gait: 0,
            aim: rig.bow ? settings.aim : 0,
            arrows: rig.bow ? 10 : 0,
            maxArrows: rig.bow ? 10 : 0,
            spottedUntil: 0,
            discovered: true,
            constructionId: -1,
            regroup: false,
            slip: false,
            desertion: null,
        }
    }

    /** 周期内の時刻 t（秒）から兵士の状態を作る。毎回作り直すので、どの時刻へ飛んでも同じ姿勢になる。 */
    function pose(rig: TroopRig, t: number, cycle: number) {
        const s = soldier(rig)
        let phase = ''
        let hitAt: number | undefined
        switch (settings.motion) {
            case 'walk':
            case 'run': {
                const speed = (rig.rider ? SPEED.rider : SPEED.foot)[settings.motion]
                Object.assign(s, { moving: true, state: 'advance', vy: speed, gait: t * speed })
                phase = '1周期 ' + (strideLength(rig.rider, settings.motion === 'run', rig.scale) / METER).toFixed(2) + ' m'
                break
            }
            case 'idle':
                phase = '待機'
                break
            case 'ready':
                s.state = 'fight'
                phase = rig.bow ? '弓を構える' : '盾を構える'
                break
            case 'attack':
                s.state = 'fight'
                if (rig.bow) {
                    s.swing = Math.max(0, BOW_SWING - t)
                    phase = s.swing > 0.35 ? '発射 → 弓を下ろす' : s.swing > 0 ? 'つがえて引く' : '引き絞り'
                } else if (t < WINDUP) {
                    s.attackTimer = WINDUP - t
                    phase = '振りかぶり'
                } else if (t < WINDUP + SWING) {
                    s.swing = WINDUP + SWING - t
                    phase = t < WINDUP + 0.06 ? '命中' : '振り抜き → 復帰'
                } else phase = '構え直し'
                break
            case 'hit':
                hitAt = 0.1
                phase = t < hitAt ? '被弾前' : '被弾'
                break
            case 'death':
                s.state = 'dead'
                s.deathTime = 0.15
                phase = t < s.deathTime ? '被弾前' : t < cycle - 1.4 ? '転倒' : '戦死'
                if (t < s.deathTime) s.state = 'hold'
                break
        }
        return { s, phase, hitAt }
    }

    function render(): ViewerFrame {
        const rig = rigs[settings.owner][settings.type]
        const cycle = cycleOf(rig, settings.motion)
        const progress = ((clock % 1) + 1) % 1
        const t = progress * cycle
        const { s, phase, hitAt } = pose(rig, t, cycle)
        const height = canvas.clientHeight || 720
        autoView.viewportHeight = height
        let view = autoView
        if (settings.lod !== 'auto') {
            selector.position.set(0, rig.height / 2, (LOD_DISTANCE[settings.lod]! * rig.height) / 7)
            selector.lookAt(0, rig.height / 2, 0)
            selector.updateMatrixWorld()
            view = fixedView
        }
        visibility.prepare([s], flat, 0, () => rig.radius, view)
        army.select([s], visibility, view)
        // 被弾の姿勢は体力が減った時刻から数える。直前の体力を一度渡してから減らす。
        const time = s.state === 'dead' ? t : t + 10
        if (hitAt !== undefined && t >= hitAt) {
            army.write(s, 0, hitAt + 10, flat, visibility, true)
            army.finish()
            s.hp = 90
            army.write(s, 0, hitAt + 10, flat, visibility, true)
            army.finish()
        }
        const level = army.write(s, 0, time, flat, visibility, true)
        army.finish()
        grid.position.z = s.moving ? -(s.gait % 1) : 0
        controls.update()
        renderer.render(scene, camera)
        return { progress, cycle, level, triangles: renderer.info.render.triangles, phase }
    }

    function frame(angle: number) {
        const rig = rigs[settings.owner][settings.type]
        const long = rig.rider || rig.pike
        const y = rig.height * 0.5
        const z = long ? rig.height * 0.25 : 0
        const distance = rig.height * (long ? 3.4 : 2.6) * Math.max(1, 1.2 / camera.aspect)
        controls.target.set(0, y, z)
        camera.position.set(distance * Math.sin(angle), y + distance * 0.16, z + distance * Math.cos(angle))
        controls.minDistance = rig.height * 0.4
        controls.maxDistance = rig.height * 90
        controls.update()
    }

    function resize() {
        const w = canvas.clientWidth,
            h = canvas.clientHeight
        if (!w || !h) return
        renderer.setSize(w, h, false)
        camera.aspect = w / h
        camera.updateProjectionMatrix()
    }

    return {
        get settings() {
            return settings
        },
        update(next: Partial<ViewerSettings>) {
            const changedUnit = (next.owner && next.owner !== settings.owner) || (next.type && next.type !== settings.type)
            if (next.motion && next.motion !== settings.motion) clock = 0
            settings = { ...settings, ...next }
            if (changedUnit) frame(Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z))
        },
        /** 周期の割合で進める。 */
        advance(seconds: number) {
            const rig = rigs[settings.owner][settings.type]
            clock += seconds / cycleOf(rig, settings.motion)
        },
        seek(progress: number) {
            clock = progress
        },
        /** 攻撃の命中、被弾、転倒の瞬間へ移る。 */
        seekKey() {
            const rig = rigs[settings.owner][settings.type]
            const cycle = cycleOf(rig, settings.motion)
            const at = { attack: rig.bow ? 0 : WINDUP + 1e-4, hit: 0.1 + 0.1, death: cycle - 1.4 }[
                settings.motion as 'attack' | 'hit' | 'death'
            ]
            if (at !== undefined) clock = at / cycle
        },
        frame,
        resize,
        render,
        dispose() {
            controls.dispose()
            army.destroy()
            disposeTextures()
            material.dispose()
            floor.geometry.dispose()
            ;(floor.material as T.Material).dispose()
            grid.dispose()
            scene.environment?.dispose()
            renderer.dispose()
        },
    }
}
