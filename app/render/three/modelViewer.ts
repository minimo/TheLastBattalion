import { fallDuration, fallRate } from './troopFall'
import * as T from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Army, Soldier, UnitType } from '../../types/game'
import { createTroopRenderer } from './troopRenderer'
import { createArmyVisibility, type ArmyView } from './armyVisibility'
import { createUnitMaterial } from './unitMaterial'
import { createGuardCore } from './guardModel'
import { rigs, type TroopRig } from './troopRig'
import { launchWidth } from './archery'
import { launchSocket } from './troopMotion'
import { gaitOffset, troopSeed } from './troopVariation'
import { createArrowGeometry } from './unitModels'
import { strideLength } from './troopGait'
import { prepareDuration } from '../../game/weapon'
import { contactTime, previewWeapon } from './weaponPreview'
import { METER } from '../../game/dimensions'

export type ViewerMotion =
    | 'idle'
    | 'tired'
    | 'ready'
    | 'walk'
    | 'run'
    | 'attack'
    | 'close'
    | 'build'
    | 'demolish'
    | 'deliver'
    | 'block'
    | 'hit'
    | 'hitLeft'
    | 'death'
    | 'deathRear'
    | 'deathLeft'
    | 'deathRight'
export type ViewerLod = 'auto' | 0 | 1 | 2 | 3 | 4

export interface ViewerSettings {
    owner: Army
    type: UnitType
    motion: ViewerMotion
    lod: ViewerLod
    /** 兵士ID。体格・配色・歩調の個体差を決める。 */
    id: number
    /** 弓の仰角（ラジアン、0〜π/2）。 */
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
export const canReady = (owner: Army, type: UnitType) => prepareDuration({ owner, type }) > 0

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
    const arrow = new T.Mesh(createArrowGeometry(), new T.MeshStandardMaterial({ vertexColors: true }))
    scene.add(arrow, group, light, new T.HemisphereLight(0xdceaff, 0x796c5b, 1.85), floor, grid)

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
            case 'deliver':
                return 1.6
            case 'idle':
                return 12.8
            case 'tired':
                return 2
            case 'ready':
                return prepareDuration(rig) + 1.6
            case 'attack':
            case 'close':
                return contactTime(rig) + (rig.bow ? BOW_SWING : SWING) + 0.35
            case 'build':
            case 'demolish':
                return WINDUP + SWING + 0.35
            case 'block':
            case 'hitLeft':
            case 'hit':
                return 1
            case 'deathRear':
            case 'deathLeft':
            case 'deathRight':
            case 'death':
                return (guard ? clips.Fall.frames / 60 : fallDuration(rig.rider)) + 1.4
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
        const offset = gaitOffset(troopSeed(s.id))
        switch (settings.motion) {
            case 'walk':
            case 'run': {
                const speed = (rig.rider ? SPEED.rider : SPEED.foot)[settings.motion]
                Object.assign(s, { moving: true, state: 'advance', vy: speed, gait: t * speed })
                phase = '1周期 ' + (strideLength(rig.rider, settings.motion === 'run', rig.scale) / METER).toFixed(2) + ' m'
                break
            }
            case 'idle':
                phase = (t >= 3.2 && t < 6.4) || t >= 9.6 ? '周囲を警戒' : '待機'
                break
            case 'tired':
                s.tired = true
                phase = '疲労'
                break
            case 'ready':
                phase = previewWeapon(s, t, true)
                break
            case 'deliver':
                s.task = 'deliver'
                s.deliveryStart = 10 - offset * 0.3
                phase = t < 0.4 ? '腰袋を取る' : t < 1.1 ? '物資を差し出す' : '手を戻す'
                break
            case 'close':
            case 'build':
            case 'demolish':
            case 'attack':
                if (settings.motion === 'close') s.crowding = 1
                if (settings.motion === 'build' || settings.motion === 'demolish') s.task = settings.motion
                s.state = 'fight'
                if (prepareDuration(rig)) phase = previewWeapon(s, t, false)
                else if (t + 1e-8 < WINDUP) {
                    s.attackTimer = WINDUP - t
                    phase = '振りかぶり'
                } else if (t < WINDUP + SWING) {
                    s.swing = WINDUP + SWING - t
                    phase = t < WINDUP + 0.06 ? '命中' : '振り抜き → 復帰'
                } else phase = '構え直し'
                break
            case 'block':
            case 'hitLeft':
            case 'hit':
                s.impact = { time: 10.1, side: settings.motion === 'hitLeft' ? -1 : 1, shield: settings.motion === 'block' }
                phase = t < 0.1 ? '被弾前' : s.impact.shield ? '盾受け' : '被弾'
                break
            case 'deathRear':
            case 'deathLeft':
            case 'deathRight':
            case 'death':
                s.state = 'dead'
                s.deathTime = 0.15
                s.impact = {
                    time: s.deathTime,
                    shield: false,
                    front: settings.motion === 'death' ? 1 : settings.motion === 'deathRear' ? -1 : 0,
                    side: settings.motion === 'deathLeft' ? -1 : settings.motion === 'deathRight' ? 1 : 0,
                }
                const progress = ((t - s.deathTime) * fallRate(offset)) / (cycle - 1.4)
                phase =
                    progress < 0
                        ? '被弾前'
                        : progress < 0.24
                          ? '被弾'
                          : progress < 0.55
                            ? '体勢を崩す'
                            : progress < 0.74
                              ? '転倒'
                              : progress < 1
                                ? '着地'
                                : '戦死'
                if (t < s.deathTime) s.state = 'hold'
                break
        }
        return { s, phase }
    }

    function render(): ViewerFrame {
        const rig = rigs[settings.owner][settings.type]
        const cycle = cycleOf(rig, settings.motion)
        const progress = ((clock % 1) + 1) % 1
        const t = progress * cycle
        const { s, phase } = pose(rig, t, cycle)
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
        const time = settings.motion.startsWith('death') || settings.motion === 'idle' || s.tired ? t : t + 10
        arrow.visible = rig.bow && settings.motion === 'attack' && s.swing > BOW_SWING - 0.18
        if (arrow.visible) {
            const { nock, axis, scale } = launchSocket(rig, s, 0)
            arrow.position.copy(nock).addScaledVector(axis, 2.4 * scale + 65 * (BOW_SWING - s.swing))
            arrow.scale.set(scale * launchWidth, scale * launchWidth, scale)
            arrow.lookAt(nock.copy(arrow.position).add(axis))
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
        const falling = settings.motion.startsWith('death')
        const y = rig.height * (falling ? 0.34 : rig.pike || rig.lancer ? 0.87 : 0.5)
        const z = long && !falling ? rig.height * 0.25 : 0
        const distance = rig.height * (falling ? 3.9 : rig.pike || rig.lancer ? 3.7 : long ? 3.4 : 2.6) * Math.max(1, 1.2 / camera.aspect)
        controls.target.set(0, y, z)
        camera.position.set(
            distance * Math.sin(angle),
            y + distance * (falling ? 0.42 : 0.16),
            z + distance * Math.cos(angle),
        )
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
            const reframe = next.motion && next.motion.startsWith('death') !== settings.motion.startsWith('death')
            settings = { ...settings, ...next }
            if (changedUnit || reframe)
                frame(Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z))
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
        seekFall(fraction: number) {
            const cycle = cycleOf(rigs[settings.owner][settings.type], settings.motion)
            clock = (0.15 + (fraction * (cycle - 1.4)) / fallRate(gaitOffset(troopSeed(settings.id)))) / cycle
        },
        seekKey() {
            const rig = rigs[settings.owner][settings.type]
            const cycle = cycleOf(rig, settings.motion)
            const keys: Partial<Record<ViewerMotion, number>> = {
                ready: prepareDuration(rig) + 0.1,
                attack: contactTime(rig) + 1e-4,
                close: contactTime(rig) + 1e-4,
                build: WINDUP + 1e-4,
                demolish: WINDUP + 1e-4,
                deliver: 0.95,
                block: 0.21,
                hit: 0.21,
                hitLeft: 0.21,
                idle: 4.8,
                tired: 1.5,
                death: cycle - 0.6,
                deathRear: cycle - 0.6,
                deathLeft: cycle - 0.6,
                deathRight: cycle - 0.6,
            }
            const at = keys[settings.motion]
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
            arrow.geometry.dispose()
            arrow.material.dispose()
            floor.geometry.dispose()
            ;(floor.material as T.Material).dispose()
            grid.dispose()
            scene.environment?.dispose()
            renderer.dispose()
        },
    }
}
