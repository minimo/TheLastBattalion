import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { getNightAlpha } from '~/game/daynight'
import { LOGICAL_SIZE, WORLD_SCALE } from '~/game/constants'
import { m } from '~/game/dimensions'
import { BATTLEFIELD_SIZE, PLAYABLE_MAX, PLAYABLE_MIN } from '~/game/playableArea'
import { isSiteKnown, isSpotted, isSquadSeen, isVisibleAt, siteInView } from '~/game/vision'
import type { useGameStore } from '~/stores/game'
import type { BattleInput } from '~/composables/useBattleInput'
import type { Army, Company, Construction, Fort, Point, Soldier, Squad, UnitType } from '~/types/game'
import { CONSTRUCTION, STAMINA } from '~/game/battleConfig'
import { isMounted } from '~/game/terrain'
import { companyLeader, companyPosition, companySquads, orderDestination, placementArea, placementMap, prepareAssaultRoutes, previewCompanyRoute, squadPosition, squadRoute, type Battle } from '~/game/battle'
import { createModelKit, FACTION, OCCLUDER_LAYER } from './three/models'
import { DEFAULT_QUALITY, QUALITY, detailScale, pixelRatio, type Quality } from './performance/quality'
import { createRenderProfile } from './renderProfile'
import { createTerrainWarmup } from './performance/terrainWarmup'
import { createShadowSchedule } from './performance/shadows'
import { HEIGHTFIELD_SIZE } from './three/heightfield'
import { createTerrainPreparation } from './three/terrainPreparation'
import { createWorld } from './three/world'
import { createVisionShade } from './three/visionShade'
import { felledCells } from '../game/construction'
import { createAtmosphere } from './three/atmosphere'
import { createPrecipitation } from './three/precipitation'
import { applySnowCover, snowCover, snowCoverOf } from './three/snowCover'
import { createMist } from './three/mist'
import { blendWeatherLook, WEATHER_LOOK } from './three/weatherLook'
import { MAP_THEME, type MapTheme } from './three/mapTheme'
import { createPlacementOverlay } from './three/placementOverlay'
import { createPathOverlay } from './three/overlays'
import { createFortCamp } from './three/fortCamp'
import { createCastle } from './three/castle'
import { COMPANY_BANNER_SCALE, createArmyRenderer } from './three/army'
import type { ArmyView } from './three/armyVisibility'
import { createConstructionRenderer } from './three/constructions'

interface GameSceneOptions {
    quality?: Quality
    canvasEl: HTMLElement
    gameStore: ReturnType<typeof useGameStore>
    input: BattleInput
}

const CLICK_TOLERANCE = 6 // px
/** 隊長の背の幟の高さの範囲（地面から、布の下端〜竿の先端。army.ts の幟の付け位置とモデルの縮尺から）。 */
const BANNER_SPAN = { foot: [8, 17], cavalry: [10.5, 19.5] } as const
/** 隊長の幟の高さの範囲。中隊長は幟を大きくして背負うので、布の上端が高い。 */
const bannerSpan = (type: UnitType, companyHead: boolean): [number, number] => {
    const [low, high] = isMounted(type) ? BANNER_SPAN.cavalry : BANNER_SPAN.foot
    return [low, companyHead ? low + (high - low) * COMPANY_BANNER_SCALE : high]
}
/** 中隊長の兵のIDと、その中隊。 */
const companyHeads = (battle: Battle) => new Map(battle.companies.flatMap(c => { const head = companyLeader(battle, c); return head ? [[head.id, c.id] as const] : [] }))
const TYPE_MARK: Record<UnitType, string> = { infantry: '歩', pikeman: '槍', archer: '弓', cavalry: '騎', supply: '補', engineer: '工', scout: '偵' }
const TYPE_NAME: Record<UnitType, string> = { infantry: '歩兵', pikeman: '槍兵', archer: '弓兵', cavalry: '騎兵', supply: '補給', engineer: '工兵', scout: '偵察' }
const TYPE_ORDER: UnitType[] = ['infantry', 'pikeman', 'archer', 'cavalry', 'supply', 'engineer', 'scout']
/** 中隊の旗の高さ（小隊の旗より上）。 */
const COMPANY_LABEL_HEIGHT = 34
/** カメラから中隊までがこれより遠いと、その中隊の小隊の旗を隠して中隊の旗だけを出す（選んでいる小隊・中隊の小隊の旗は出す）。 */
const SQUAD_LABEL_DISTANCE = 800
/**
 * 最初の視点（画面が横長のとき）。自陣を画面の下に置き、敵の方を向く。
 * ahead: 注視点を自陣の本拠地から敵の方へ出す距離 / back・up: カメラを自陣の本拠地から後ろへ引く距離と高さ。
 */
const INITIAL_VIEW = { ahead: m(300), back: m(320), up: m(360) }
/** 両軍の陣地が収まる、注視点からカメラまでの距離（メートル）。いちばん引いた視点の目安。 */
const OVERVIEW_DISTANCE = 850
/** 編成中に画面の右を覆う編成パネルの幅（右端の余白を含む、px）。DeploymentEditor の .deploy-dock と合わせる。 */
const DEPLOY_PANEL_WIDTH = 560
/** 兵の中心（兵がいなければ undefined）。 */
const membersCenter = (members: { x: number; y: number }[] | undefined) => members?.length
    ? { x: members.reduce((sum, s) => sum + s.x, 0) / members.length, y: members.reduce((sum, s) => sum + s.y, 0) / members.length }
    : undefined

export async function createGameScene({ canvasEl, gameStore, input, quality = DEFAULT_QUALITY }: GameSceneOptions) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    let settings = QUALITY[quality]
    let scale: number = settings.detail
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    renderer.domElement.setAttribute('aria-label', '3Dの戦場。中隊・小隊の旗をドラッグして移動・攻撃を指示、長押しでメニュー。何もない場所からの左ドラッグで回転、右ドラッグとShiftを押しながらの左ドラッグでパン、ホイールで拡大縮小。タッチ画面・トラックパッドの2本指の横ドラッグで左右回転、ピンチで拡大縮小。')
    canvasEl.appendChild(renderer.domElement)
    const labels = document.createElement('div')
    labels.className = 'world-labels'
    canvasEl.appendChild(labels)
    // 画面の左下に出す、1秒あたりの描画回数。
    const fpsLabel = document.createElement('div')
    fpsLabel.className = 'fps-counter'
    fpsLabel.setAttribute('aria-hidden', 'true')
    canvasEl.appendChild(fpsLabel)
    /** FPS の表示を書き換える間隔（ms）。毎フレーム書き換えると数字がちらついて読めない。 */
    const FPS_INTERVAL = 500
    const fps = { since: 0, frames: 0 }
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0xb6c9cb)
    const atmosphere = createAtmosphere(scene, MAP_THEME.standard.sky)
    const precipitation = createPrecipitation(scene)
    const mist = createMist(scene)
    const pmrem = new THREE.PMREMGenerator(renderer)
    const environmentScene = new RoomEnvironment()
    const environment = pmrem.fromScene(environmentScene, .04)
    scene.environment = environment.texture
    scene.environmentIntensity = .45
    environmentScene.dispose()
    pmrem.dispose()
    // 手前の描画距離を詰めすぎると遠くの深度の精度が落ち、壁と窓のように近接した面がちらつく。
    const camera = new THREE.PerspectiveCamera(42, 16 / 9, 8, 12000 * WORLD_SCALE)
    const controls = new OrbitControls(camera, canvasEl)
    controls.enableDamping = true
    controls.enablePan = true
    controls.screenSpacePanning = false
    controls.panSpeed = 1.15
    // Individual soldiers are small; allow a closer view than no-life-king.
    controls.minDistance = 30
    controls.minPolarAngle = .25
    controls.maxPolarAngle = Math.PI / 2.3
    // As in no-life-king, the left button orbits only for gestures that start away from a banner.
    controls.mouseButtons = { LEFT: null as unknown as THREE.MOUSE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }
    controls.touches = { ONE: null as unknown as THREE.TOUCH, TWO: THREE.TOUCH.DOLLY_ROTATE }
    // Trackpads send two-finger swipes as wheel events, not touch pointers.
    // Capture horizontal swipes before OrbitControls treats them as zoom input.
    const trackpadRotate = (event: WheelEvent) => {
        if (!controls.enabled || event.ctrlKey || Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? canvasEl.clientWidth : 1
        controls.rotateLeft(-event.deltaX * pixels * Math.PI * 2 / Math.max(1, canvasEl.clientHeight))
    }
    canvasEl.addEventListener('wheel', trackpadRotate, { capture: true, passive: false })
    // 寄るときはカーソル（ピンチでは2本の指の中点）へ向かい、引くときは寄る前の注視点へ戻りながら離れる。
    // OrbitControls は注視点を中心に寄り引きし、ホイールやピンチのイベントの中ですぐカメラを動かす。
    // そこで OrbitControls より先（capture）に寄り引きの前の状態を控え、後（window へ伝わってから）に視点をずらす。
    /** 寄り始める前の注視点と距離。引いてこの距離まで戻ると注視点も元に戻る。パンや部隊へのカメラ移動で忘れる。 */
    let zoomOrigin: { target: THREE.Vector3; distance: number } | null = null
    /** 寄り引きの前の注視点と距離、寄るときはそのときカーソルの下にあった地面の点。 */
    let zoomStart: { target: THREE.Vector3; distance: number; anchor: THREE.Vector3 | undefined } | null = null
    const beginZoom = (zoomIn: boolean, x: number, y: number) => {
        if (!controls.enabled) return
        const distance = camera.position.distanceTo(controls.target)
        if (zoomIn && !zoomOrigin) zoomOrigin = { target: controls.target.clone(), distance }
        zoomStart = { target: controls.target.clone(), distance, anchor: zoomIn ? groundUnder(x, y) : undefined }
    }
    /**
     * 寄ったときは anchor を中心に縮めたのと同じ位置へ視点ごとずらし（カーソルの下の地面が画面上で動かない）、
     * 引いたときは引いた分の割合だけ寄る前の注視点へ視点ごと戻す。
     */
    const endZoom = () => {
        if (!zoomStart) return
        const { target: targetBefore, distance: distanceBefore, anchor } = zoomStart
        zoomStart = null
        const distance = camera.position.distanceTo(controls.target)
        if (distance < distanceBefore) {
            if (!anchor) return
            const shift = anchor.sub(targetBefore).multiplyScalar(1 - distance / distanceBefore)
            controls.target.add(shift)
            camera.position.add(shift)
            return
        }
        if (!zoomOrigin || distance === distanceBefore) return
        const t = Math.min(1, (distance - distanceBefore) / Math.max(1e-6, zoomOrigin.distance - distanceBefore))
        const shift = zoomOrigin.target.clone().sub(controls.target).multiplyScalar(t)
        controls.target.add(shift)
        camera.position.add(shift)
        if (t >= 1) zoomOrigin = null
    }
    const zoomByWheel = (event: WheelEvent) => { if (event.deltaY) beginZoom(event.deltaY < 0, event.clientX, event.clientY) }
    canvasEl.addEventListener('wheel', zoomByWheel, { capture: true, passive: true })
    // 指の間隔が広がれば寄る向きとする。
    const touches = new Map<number, { x: number; y: number }>()
    const touchSpan = () => {
        const [a, b] = [...touches.values()]
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    }
    let pinchSpan = 0
    const pinchDown = (event: PointerEvent) => {
        if (event.pointerType !== 'touch') return
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
        pinchSpan = touchSpan()
    }
    const pinchMove = (event: PointerEvent) => {
        if (!touches.has(event.pointerId)) return
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY })
        const span = touchSpan()
        if (touches.size === 2 && pinchSpan && span !== pinchSpan) {
            const [a, b] = [...touches.values()]
            beginZoom(span > pinchSpan, (a!.x + b!.x) / 2, (a!.y + b!.y) / 2)
        }
        pinchSpan = span
    }
    const pinchUp = (event: PointerEvent) => {
        if (!touches.delete(event.pointerId)) return
        pinchSpan = touchSpan()
    }
    canvasEl.addEventListener('pointerdown', pinchDown, { capture: true, passive: true })
    canvasEl.addEventListener('pointermove', pinchMove, { capture: true, passive: true })
    canvasEl.addEventListener('pointerup', pinchUp, { capture: true, passive: true })
    canvasEl.addEventListener('pointercancel', pinchUp, { capture: true, passive: true })
    window.addEventListener('wheel', endZoom, { passive: true })
    window.addEventListener('pointermove', endZoom, { passive: true })
    /** 部隊へのカメラ移動。動いている部隊を追うため、毎フレーム現在の重心へ向けて補間する。 */
    let focus: { at: () => Point | undefined; elapsed: number; target: THREE.Vector3; offset: THREE.Vector3; endOffset: THREE.Vector3 } | null = null
    const FOCUS_DURATION = .9, FOCUS_MAX_DISTANCE = 420
    const easeInOutCubic = (t: number) => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2
    const startFocus = (at: () => Point | undefined, maxDistance: number) => {
        const offset = camera.position.clone().sub(controls.target)
        // 向きは保ったまま、遠すぎるときだけ寄せる。
        const endOffset = offset.clone().setLength(Math.min(offset.length(), maxDistance))
        zoomOrigin = null
        focus ={ at, elapsed: 0, target: controls.target.clone(), offset, endOffset }
    }
    const focusSquad = (squadId: number) => {
        if (!gameStore.battle?.squadById.has(squadId)) return
        startFocus(() => gameStore.battle?.squadById.get(squadId)?.center, FOCUS_MAX_DISTANCE)
    }
    /** 中隊へのカメラ移動。中隊の小隊が見渡せるよう、小隊より少し引いて止める。 */
    const focusCompany = (companyId: number) => {
        if (!gameStore.battle?.companyById.has(companyId)) return
        startFocus(() => {
            const battle = gameStore.battle, company = battle?.companyById.get(companyId)
            return battle && company ? companyPosition(battle, company) : undefined
        }, FOCUS_MAX_DISTANCE * 1.6)
    }
    const updateFocus = (delta: number) => {
        if (!focus) return
        const center = focus.at()
        if (!center) { focus = null; return }
        focus.elapsed += delta
        const t = Math.min(1, focus.elapsed / FOCUS_DURATION), k = easeInOutCubic(t)
        const goal = new THREE.Vector3(center.x, surfaceAt(center.x, center.y), center.y)
        controls.target.lerpVectors(focus.target, goal, k)
        camera.position.copy(controls.target).add(focus.offset.clone().lerp(focus.endOffset, k))
        if (t >= 1) focus = null
    }
    const cancelFocus = () => { focus = null }
    canvasEl.addEventListener('wheel', cancelFocus, { capture: true, passive: true })
    const resetCamera = () => {
        focus = null
        zoomOrigin = null
        controls.enableDamping = false
        controls.update() // Flush any rotation momentum before restoring the view.
        // 自軍の後ろ上空から陣地の正面の方を望む。自陣が画面の下に来るよう、注視点は自陣の少し前。
        const homes = gameStore.battle?.homes
        const center = LOGICAL_SIZE / 2
        const own = homes?.player ?? { x: center - BATTLEFIELD_SIZE / 2, y: center }, enemy = homes?.cpu ?? { x: center + BATTLEFIELD_SIZE / 2, y: center }
        // 陣地の正面（front: +1 は +X、-1 は -X）の向きを見る。陣地と敵の位置がずれていても、陣地をまっすぐ見下ろす。
        const toEnemy = homes?.player ? new THREE.Vector2(homes.player.front, 0) : new THREE.Vector2(enemy.x - own.x, enemy.y - own.y)
        if (toEnemy.lengthSq() < 1) toEnemy.set(1, 0)
        toEnemy.normalize()
        const fit = Math.max(1, 1.6 / camera.aspect)
        const target = new THREE.Vector3(own.x + toEnemy.x * INITIAL_VIEW.ahead, 24, own.y + toEnemy.y * INITIAL_VIEW.ahead)
        camera.position.set(own.x - toEnemy.x * INITIAL_VIEW.back * fit, 24 + INITIAL_VIEW.up * fit, own.y - toEnemy.y * INITIAL_VIEW.back * fit)
        // 編成中は右側が編成パネルで隠れるので、カメラごと右へずらして景色を左へ寄せる（パネルの幅の4分の1）。
        // ずらす幅は自陣までの距離で決める（近くの物ほど画面で大きく動くので、注視点の距離で決めると自陣が寄りすぎる）。
        const width = canvasEl.clientWidth
        if (gameStore.status === 'deploying' && width > DEPLOY_PANEL_WIDTH * 1.5) {
            const visibleWidth = 2 * camera.position.distanceTo(new THREE.Vector3(own.x, 24, own.y)) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect
            const shift = visibleWidth * DEPLOY_PANEL_WIDTH / width / 4
            const right = new THREE.Vector3(-toEnemy.y, 0, toEnemy.x).multiplyScalar(shift)
            target.add(right); camera.position.add(right)
        }
        controls.target.copy(target)
        // 引けるのは、戦場全体（両軍の陣地）を見渡せる距離の少し先まで。
        controls.maxDistance = Math.max(camera.position.distanceTo(controls.target), m(OVERVIEW_DISTANCE) * fit) * 1.1
        camera.zoom = 1
        camera.updateProjectionMatrix()
        controls.update()
        controls.enableDamping = true
    }
    resetCamera()
    if (import.meta.dev) {
        // Development aid for inspecting models: frame a world point from a given offset.
        Object.assign(window, { __tlbView: (x: number, y: number, z: number, dx: number, dy: number, dz: number) => {
            controls.target.set(x, y, z); camera.position.set(x + dx, y + dy, z + dz); controls.update()
        }, __tlbStore: gameStore })
    }
    const sky = new THREE.HemisphereLight(0xc8e5e4, 0x56634d, 2.2)
    const sun = new THREE.DirectionalLight(0xffdeb3, 3)
    // 影を落とす範囲は戦場全体には広げず、カメラの注視点の周りに付いて動かす（影の細かさを保つ）。
    const SUN_OFFSET = new THREE.Vector3(-216, 750, -216), SHADOW_HALF = 1200
    sun.position.set(LOGICAL_SIZE / 2, 0, LOGICAL_SIZE / 2).add(SUN_OFFSET)
    sun.target.position.set(LOGICAL_SIZE / 2, 0, LOGICAL_SIZE / 2)
    sun.castShadow = true
    sun.shadow.mapSize.setScalar(settings.shadowSize)
    // 接写時は影の画素を手前の枝葉と足元に割く。段階の境目で頻繁に切り替えない。
    let shadowHalf = 0
    /** 影の範囲を注視点へ寄せる。影の網目の大きさ単位で動かし、動かすたびに影の縁がちらつかないようにする。 */
    const followShadow = () => {
        const distance = camera.position.distanceTo(controls.target)
        const half = distance < (shadowHalf === 180 ? 125 : 100) ? 180
            : distance < (shadowHalf === 480 ? 350 : 300) ? 480 : SHADOW_HALF
        if (half !== shadowHalf) {
            // 接写で足元の斜面や手前の枝を切らない。引いたら遠景用の深度精度に戻す。
            const near = half === 180 ? 6.5 : 8
            if (camera.near !== near) {
                camera.near = near
                camera.updateProjectionMatrix()
            }
            shadowHalf = half
            Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 2600 })
            sun.shadow.camera.updateProjectionMatrix()
            sun.shadow.normalBias = half / 1000
            sun.shadow.needsUpdate = true
        }
        const shadowTexel = half * 2 / sun.shadow.mapSize.x
        const x = Math.round(controls.target.x / shadowTexel) * shadowTexel, z = Math.round(controls.target.z / shadowTexel) * shadowTexel
        sun.target.position.set(x, 0, z)
        sun.position.set(x, 0, z).add(SUN_OFFSET)
    }
    const shadowSchedule = createShadowSchedule()
    let stationaryFrames = 0, mergeDistantTrees = true
    const terrainWarmup = createTerrainWarmup(renderer, camera, scene, sun)
    sun.shadow.bias = -.0004
    scene.add(sky, sun, sun.target)
    let light: MapTheme['light'] = MAP_THEME.standard.light
    const sunDay = new THREE.Color(), sunNight = new THREE.Color()
    const applyTheme = (theme: MapTheme) => {
        light = theme.light
        atmosphere.setTheme(theme.sky)
        sky.color.set(light.sky); sky.groundColor.set(light.ground)
        sunDay.set(light.sun); sunNight.set(light.nightSun)
    }
    const kit = createModelKit()
    // 地面の積雪。暗さの書き換えより先に付ける（どちらも同じ素材のシェーダーを書き換える）。
    applySnowCover(kit.surfaces.ground)
    const weatherLook = { ...WEATHER_LOOK.clear }
    // タイトルでは戦場を作らない。初戦も再戦も startGame で確定した地図から一度だけ生成する。
    const terrainPreparation = createTerrainPreparation(HEIGHTFIELD_SIZE)
    let world: ReturnType<typeof createWorld> | undefined
    let mapReference: number[][] | undefined
    const visionShade = createVisionShade()
    /** 敵をすべて表示するか（戦闘が終わったあとと、開発時の確認用）。 */
    const revealAll = () => gameStore.isGameOver || gameStore.revealEnemies
    /** プレイヤーから部隊が見えるか。 */
    const squadShown = (squad: Squad) => squad.owner === 'player' || revealAll() || isSquadSeen(squad)
    const playerSees = (battle: Battle, s: Soldier) => s.owner === 'player'
        || (s.state === 'dead' ? isVisibleAt(battle.vision, 'player', s.x, s.y) : isSpotted(battle, s))
    const soldierShown = (s: Soldier) => revealAll() || playerSees(gameStore.battle!, s)
    const toggleReveal = (event: KeyboardEvent) => { if (event.key === 'v' && !event.repeat) gameStore.revealEnemies = !gameStore.revealEnemies }
    if (import.meta.dev) window.addEventListener('keydown', toggleReveal)
    const army = createArmyRenderer(scene)
    // ?guard=0 skips HD downloads. All distances use the new rig.
    const guardHD = new URLSearchParams(window.location.search).get('guard') !== '0'
    const armyView: ArmyView = {
        camera, light: sun, viewportHeight: canvasEl.clientHeight, unitDistance: settings.unitDistance,
        guardDetail: guardHD && quality !== 'low',
    }
    const renderTimings = { frameCpuMs: 0, simulationMs: 0, labelsMs: 0, armyMs: 0, renderSubmitMs: 0 }
    const profile = import.meta.dev ? createRenderProfile(renderer) : undefined
    if (import.meta.dev) Object.assign(window, { __tlbTreeOverview: (merge: boolean) => {
        mergeDistantTrees = merge
        if (!world) return
        world.cullTrees?.(camera, SUN_OFFSET)
        if (merge && stationaryFrames >= 3 && shadowHalf === SHADOW_HALF) world.cullTrees?.(camera, SUN_OFFSET, sun.shadow.getFrustum())
    }, __tlbPrepareTerrain: terrainPreparation.start, __tlbProfile: profile!.api, __tlbRenderStats: () => ({
        army: { ...army.stats }, terrainSource: terrainPreparation.source, ...renderTimings,
        quality, pixelRatio: renderer.getPixelRatio(), shadowSize: sun.shadow.map?.width, detailScale: scale,
        drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles, shadowUpdated: sun.shadow.autoUpdate,
    }) })
    const terrainAt = (x: number, y: number) => world?.field.surfaceAt(x, y) ?? 0
    const constructions = createConstructionRenderer(kit, terrainAt)
    /** 木を切り払った戦闘（戦い直したら木を戻す）。 */
    let fellingBattle: unknown
    scene.add(constructions.group)
    /** 地面の高さ（完成した橋の上では床の高さ）。 */
    const surfaceAt = (x: number, y: number) => constructions.surfaceAt(x, y) ?? terrainAt(x, y)
    /** 水に浸かる深さ（0〜1）: 水底が水面より下がるほど深い。凍った川は歩いて渡るので浸からない。 */
    const wadeAt = (x: number, y: number) => Math.max(0, Math.min(1, -(world?.field.heightAt(x, y) ?? 0) / 1.2))

    // 旗を書き換えた直後に clientWidth を読むと、旗の数だけレイアウトが走る。
    // カメラの投影行列と同時に更新する CSS ピクセル寸法を使う。
    const canvasSize = new THREE.Vector2()
    const screenPoint = new THREE.Vector3()
    const project = (x: number, y: number, elevation = 0, ground = surfaceAt(x, y)) => {
        const point = screenPoint.set(x, ground + elevation, y).project(camera)
        return { x: (point.x + 1) * canvasSize.x / 2, y: (1 - point.y) * canvasSize.y / 2, visible: point.z > -1 && point.z < 1 && Math.abs(point.x) < 1.1 && Math.abs(point.y) < 1.1 }
    }
    // ---- ラベルの隠れ判定（地形や建物の後ろにあるラベルは出さない） ----
    const occlusionRay = new THREE.Raycaster()
    occlusionRay.layers.set(OCCLUDER_LAYER)
    /** 地形のいちばん高い所。視線がこれより上に出たら、もう地形には隠れない。 */
    let terrainTop: { world: typeof world | null; height: number } = { world: null, height: 0 }
    const terrainTopHeight = (world: ReturnType<typeof createWorld>) => {
        if (terrainTop.world !== world) {
            const [terrain, surroundings] = world.pickables
            const box = new THREE.Box3().setFromObject(terrain!).union(new THREE.Box3().setFromObject(surroundings!))
            terrainTop = { world, height: box.max.y }
        }
        return terrainTop.height
    }
    const isOccluded = (point: THREE.Vector3) => {
        if (!world) return false
        const toCamera = camera.position.clone().sub(point)
        const distance = toCamera.length()
        toCamera.divideScalar(distance)
        // 地形は高さを辿って調べる（地形のメッシュへのレイキャストは重い）。
        const top = terrainTopHeight(world)
        for (let t = 4; t < distance; t += 6) {
            const y = point.y + toCamera.y * t
            if (y > top) break
            if (y < world.field.heightAt(point.x + toCamera.x * t, point.z + toCamera.z * t)) return true
        }
        // 本陣・城・建設物は、大きな部材だけの隠れ判定用の形で調べる（半透明の下見は含まない）。
        // ラベルのすぐ下の自分の建物は数えない。
        occlusionRay.set(point, toCamera)
        occlusionRay.far = distance
        const hits = occlusionRay.intersectObjects([...camps.map(c => c.camp.group), constructions.group], true)
        return hits.some(hit => hit.distance > 4 && isShown(hit.object))
    }
    const isShown = (object: THREE.Object3D | null): boolean => !object || (object.visible && isShown(object.parent))
    const hideLabel = (label: HTMLElement) => { if (!label.hidden) label.hidden = true }
    const labelPoint = new THREE.Vector3()
    const placeLabel = (label: HTMLElement, x: number, y: number, h: number) => {
        const ground = surfaceAt(x, y)
        const p = project(x, y, h, ground)
        if (!p.visible || isOccluded(labelPoint.set(x, ground + h, y))) {
            hideLabel(label)
            return false
        }
        label.style.transform = `translate(-50%, -100%) translate(${p.x}px, ${p.y}px)`
        if (label.hidden) label.hidden = false
        return true
    }
    const factionColor = (owner: Fort['owner']) => `#${FACTION[owner].toString(16).padStart(6, '0')}`

    type CampVisual = { fort: Fort; camp: ReturnType<typeof createFortCamp> | ReturnType<typeof createCastle>; label: HTMLSpanElement }
    let camps: CampVisual[] = []
    const buildCamps = (forts: Fort[]) => {
        camps.forEach(c => { c.camp.destroy(); c.label.remove() })
        camps = forts.map(fort => {
            // 攻城戦・防衛戦の守り手は岩山の城、攻防戦はベースキャンプ型の砦。
            const camp = fort.kind === 'castle' ? createCastle(fort, kit) : createFortCamp(fort, kit)
            const label = document.createElement('span')
            label.className = `world-label fort-label ${fort.owner}`
            label.style.setProperty('--faction', factionColor(fort.owner))
            labels.appendChild(label)
            scene.add(camp.group)
            visionShade.apply(camp.group)
            return { fort, camp, label }
        })
    }

    // 部隊の旗。no-life-kingの拠点ラベルと同じく、透明な押下対象を兼ねる。
    const squadLabels = new Map<number, { label: HTMLButtonElement; name: HTMLSpanElement; count: HTMLSpanElement; ammo: HTMLSpanElement }>()
    const makeSquadLabel = (squad: Squad) => {
        const label = document.createElement('button')
        label.type = 'button'
        label.className = `world-label squad-label ${squad.owner}`
        label.dataset.squad = String(squad.id)
        label.style.setProperty('--faction', factionColor(squad.owner))
        const name = document.createElement('span'), count = document.createElement('span'), ammo = document.createElement('span')
        name.className = 'squad-name'; count.className = 'squad-count'; ammo.className = 'squad-ammo'
        name.textContent = `${TYPE_MARK[squad.type]}${squad.number}`
        label.append(name, count, ammo)
        labels.appendChild(label)
        const visual = { label, name, count, ammo }
        squadLabels.set(squad.id, visual)
        return visual
    }
    const removeSquadLabels = () => { squadLabels.forEach(v => v.label.remove()); squadLabels.clear() }
    // 中隊の旗（小隊の旗より上に掲げる）。
    const companyLabels = new Map<number, { label: HTMLButtonElement; name: HTMLSpanElement; count: HTMLSpanElement }>()
    const makeCompanyLabel = (company: Company) => {
        const label = document.createElement('button')
        label.type = 'button'
        label.className = `world-label company-label ${company.owner}`
        label.dataset.company = String(company.id)
        label.style.setProperty('--faction', factionColor(company.owner))
        const name = document.createElement('span'), count = document.createElement('span')
        name.className = 'company-name'; count.className = 'company-count'
        label.append(name, count)
        labels.appendChild(label)
        const visual = { label, name, count }
        companyLabels.set(company.id, visual)
        return visual
    }
    const removeCompanyLabels = () => { companyLabels.forEach(v => v.label.remove()); companyLabels.clear() }
    // 建設物の名前と、建設の進み具合・耐久ゲージ。
    const constructionLabels = new Map<number, { site: Construction; owner: Army; label: HTMLSpanElement; name: HTMLSpanElement; fill: HTMLSpanElement }>()
    const removeConstructionLabels = () => { constructionLabels.forEach(v => v.label.remove()); constructionLabels.clear() }
    const updateConstructionLabels = (sites: Construction[]) => {
        const alive = new Set<number>()
        // ドラッグ中、離すと指示の相手になる建設物（敵・味方や指示の種類に関わらず）。
        const target = input.dropTarget()?.constructionId ?? null
        for (const site of sites) {
            // 敵の建設物の名前と進み具合・耐久は、視界の中にあるときだけ出す。
            if (site.owner !== 'player' && !revealAll() && !siteInView(gameStore.battle!, site, 'player')) continue
            alive.add(site.id)
            let visual = constructionLabels.get(site.id)
            // 占領されて持ち主が変わったら、その軍の色で作り直す。
            if (visual && (visual.site !== site || visual.owner !== site.owner)) { visual.label.remove(); visual = undefined }
            if (!visual) {
                const label = document.createElement('span')
                label.className = `world-label construction-label ${site.owner}`
                label.style.setProperty('--faction', factionColor(site.owner))
                const name = document.createElement('span'), gauge = document.createElement('span'), fill = document.createElement('span')
                name.className = 'construction-name'; gauge.className = 'construction-gauge'; fill.className = 'construction-gauge-fill'
                gauge.appendChild(fill)
                label.append(name, gauge)
                labels.appendChild(label)
                visual = { site, owner: site.owner, label, name, fill }
                constructionLabels.set(site.id, visual)
            }
            const name = CONSTRUCTION[site.kind].name
            const text = !site.complete ? `${name} 建設中${Math.floor(site.progress * 100)}%` : site.occupation > 0 ? `${name} 占領中${Math.floor(site.occupation * 100)}%` : name
            if (visual.name.textContent !== text) visual.name.textContent = text
            const width = `${Math.max(0, Math.min(100, site.hp / site.maxHp * 100)).toFixed(1)}%`
            if (visual.fill.style.width !== width) visual.fill.style.width = width
            visual.label.setAttribute('aria-label', `${text} 耐久${Math.ceil(site.hp)}/${site.maxHp}`)
            visual.label.classList.toggle('damaged', site.complete && site.hp < site.maxHp * .4)
            visual.label.classList.toggle('is-target', target === site.id)
            placeLabel(visual.label, site.center.x, site.center.y, site.kind === 'outpost' ? 26 : 12)
        }
        constructionLabels.forEach((v, id) => { if (!alive.has(id)) { v.label.remove(); constructionLabels.delete(id) } })
    }

    const pathOverlay = createPathOverlay(camera, canvasEl, terrainAt, isOccluded)
    scene.add(pathOverlay.group)
    const placementOverlay = createPlacementOverlay(terrainAt)
    scene.add(placementOverlay.group)
    /** 塗っているマスの持ち主（ドラッグしている間は他の部隊も地形も動かないので、掴んだときに1度だけ塗る）。 */
    let placementKey = ''
    const updatePlacementOverlay = () => {
        const target = input.placementTarget()
        const key = target ? JSON.stringify(target) : ''
        if (key === placementKey) return
        placementKey = key
        if (target) placementOverlay.show(placementMap(gameStore.battle!, target))
        else placementOverlay.clear()
    }
    let pathKey = ''
    const updatePaths = () => {
        const battle = gameStore.battle!
        const dragging = input.dragging.value
        const selected = input.selectedSquadId.value !== null ? battle.squadById.get(input.selectedSquadId.value) : undefined
        if (input.selectedSquadId.value !== null && !selected) input.selectSquad(null)
        const selectedCompany = input.selectedCompanyId.value !== null ? battle.companyById.get(input.selectedCompanyId.value) : undefined
        if (input.selectedCompanyId.value !== null && !selectedCompany) input.selectCompany(null)
        const draggingCompany = input.draggingCompany.value !== null ? battle.companyById.get(input.draggingCompany.value) : undefined
        const preview = input.previewCommand()
        const companyPreview = input.previewCompanyCommand()
        const cursor = input.worldMousePos.value
        const squadKey = (squad: Squad) => `${squad.id}:${squad.order}:${Math.round(squadPosition(battle, squad).x / 4)}:${Math.round(squadPosition(battle, squad).y / 4)}:${Math.round(squad.anchor.x / 4)}:${Math.round(squad.anchor.y / 4)}`
        const key = [dragging, input.draggingCompany.value, input.hoverSquadId.value, input.hoverCompanyId.value, Math.round(cursor.x / 4), Math.round(cursor.y / 4), preview?.order, companyPreview?.order,
            selected ? squadKey(selected) : '', selectedCompany ? companySquads(battle, selectedCompany.id).map(squadKey).join(',') : '',
            Math.floor(animationTime * 4)].join('|')
        if (key === pathKey) return
        pathKey = key
        pathOverlay.clear()
        if (gameStore.status === 'deploying') {
            // 開戦前は指示を出せないので、置ける範囲の枠だけを引く。
            if (input.placementTarget()) { const area = placementArea(battle, 'player'); pathOverlay.add([...area, area[0]!], 'player', false) }
        } else if (draggingCompany) {
            // 離したら出る指示で中隊長の小隊が進む経路を、指示を出したあとの矢印と同じく引く。
            const route = companyPreview && cursor.x > -9000 ? previewCompanyRoute(battle, draggingCompany.id, companyPreview) : undefined
            if (route) pathOverlay.add(route)
        } else if (typeof dragging === 'number') {
            const squad = battle.squadById.get(dragging)
            // 矢印はラベルの立つ隊長の幟から、狙う部隊なら相手の隊長の幟へ引く。
            const targetSquad = preview?.order === 'attack' || preview?.order === 'support' ? battle.squadById.get(preview.targetSquadId!) : undefined
            const target = targetSquad ? squadPosition(battle, targetSquad)
                : preview?.constructionId !== undefined ? battle.constructionById.get(preview.constructionId)?.center : preview?.point ?? cursor
            if (squad && target && cursor.x > -9000) pathOverlay.add([squadPosition(battle, squad), target])
        } else {
            // 選んでいる小隊の行き先を示す。中隊なら小隊ごとには引かず、中隊長の幟から中隊長の小隊の行き先へ1本だけ引く。
            // 敵は選んでも情報を見るだけなので、行き先は引かない。
            const head = selectedCompany ? battle.squadById.get(selectedCompany.leaderSquadId) : undefined
            for (const squad of selected ? [selected] : head ? [head] : []) {
                if (squad.owner !== 'player') continue
                const destination = orderDestination(battle, squad)
                const from = squadPosition(battle, squad)
                if (destination && Math.hypot(destination.x - from.x, destination.y - from.y) > 20) pathOverlay.add(squadRoute(battle, squad, destination), squad.owner)
            }
        }
    }

    // ---- 入力（no-life-kingと同じく、押した瞬間に旗の上かどうかで操作を決める） ----
    const raycaster = new THREE.Raycaster()
    /** ポインターの下にある隊長の幟の小隊・中隊長の幟の中隊（ラベルの上ではないとき）。 */
    let bannerHover: number | null = null
    let bannerCompanyHover: number | null = null
    let activePointer: number | null = null
    let backgroundGesture = false
    let pressed: { x: number; y: number } | null = null
    const setBackgroundGesture = (enabled: boolean) => {
        controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.ROTATE : null as unknown as THREE.MOUSE
        controls.touches.ONE = enabled ? THREE.TOUCH.PAN : null as unknown as THREE.TOUCH
    }
    const endGesture = () => {
        activePointer = null
        backgroundGesture = false
        pressed = null
        setBackgroundGesture(false)
        renderer.domElement.style.cursor = 'default'
    }
    /** 画面上の点（clientX/Y）の下にある地面の点。 */
    const groundUnder = (x: number, y: number) => {
        if (!world) return
        const rect = renderer.domElement.getBoundingClientRect()
        camera.updateMatrixWorld()
        raycaster.setFromCamera(new THREE.Vector2((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1), camera)
        return raycaster.intersectObjects(world.pickables, true)[0]?.point
    }
    const groundPoint = (event: PointerEvent) => {
        const ground = groundUnder(event.clientX, event.clientY)
        return ground ? { x: ground.x, y: ground.z } : { x: -10000, y: -10000 }
    }
    const pointer = (event: PointerEvent) => {
        // Pointer capture targets the wrapper; resolve the banner under the cursor.
        const element = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-squad], [data-company]')
        // 隊長の幟もラベルと同じく部隊の旗として扱う（指すとラベルが光り、押せばドラッグ・長押しできる）。中隊長の幟は中隊の旗。
        const banner = element ? { squadId: null, companyId: null } : bannerAt(event)
        bannerHover = banner.squadId
        bannerCompanyHover = banner.companyId
        const companyId = element?.dataset.company ? Number(element.dataset.company) : bannerCompanyHover
        const squadId = element?.dataset.squad ? Number(element.dataset.squad) : bannerHover
        input.setWorldPointer(groundPoint(event), squadId, companyId)
        renderer.domElement.style.cursor = input.buildMode.value ? 'crosshair' : squadId !== null || companyId !== null ? 'pointer' : 'default'
        return { squadId, companyId }
    }
    /**
     * クリックした画面上の点に重なる隊長の幟の部隊（中隊長の幟なら中隊）。幟は宙にあって地面の点では拾えないので、
     * 竿（布の高さ）を画面へ投影した線分との距離で判定し、布の幅ほどの近さなら当たりとする。
     */
    const bannerAt = (event: PointerEvent): { squadId: number | null; companyId: number | null } => {
        const none = { squadId: null, companyId: null }
        const battle = gameStore.battle
        if (!battle) return none
        const heads = companyHeads(battle)
        const rect = canvasEl.getBoundingClientRect()
        const cx = event.clientX - rect.left, cy = event.clientY - rect.top
        let best: number | null = null, bestDistance = Infinity
        for (const squad of battle.squads) {
            const leader = battle.byId.get(squad.leaderId)
            if (!leader || leader.state === 'dead' || !soldierShown(leader)) continue
            const [low, high] = bannerSpan(squad.type, heads.has(leader.id))
            const a = project(leader.x, leader.y, low), b = project(leader.x, leader.y, high)
            if (!a.visible || !b.visible) continue
            // 布の幅（約2.5）を画面の長さに直した分を、当たりの幅にする。
            const reach = Math.max(6, Math.hypot(b.x - a.x, b.y - a.y) / (high - low) * 2.5)
            const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy || 1
            const t = Math.max(0, Math.min(1, ((cx - a.x) * dx + (cy - a.y) * dy) / length2))
            const d = Math.hypot(cx - (a.x + dx * t), cy - (a.y + dy * t))
            if (d < reach && d < bestDistance) { bestDistance = d; best = squad.id }
        }
        // 地形や建物に隠れた幟は拾わない（ラベルも隠れている）。
        const squad = best !== null ? battle.squadById.get(best) : undefined, leader = squad && battle.byId.get(squad.leaderId)
        if (!squad || !leader) return none
        const top = bannerSpan(squad.type, heads.has(leader.id))[1]
        if (isOccluded(new THREE.Vector3(leader.x, surfaceAt(leader.x, leader.y) + top, leader.y))) return none
        const company = heads.get(leader.id)
        return company !== undefined ? { squadId: null, companyId: company } : { squadId: squad.id, companyId: null }
    }
    /** クリックした幟、またはクリックした地点に最も近い兵の部隊を選ぶ。選べる部隊がなければ（地面・中隊の小隊）、選択を外す。 */
    const pickSquad = (event: PointerEvent) => {
        const battle = gameStore.battle
        const banner = bannerAt(event)
        if (banner.companyId !== null) { input.selectCompany(banner.companyId); return }
        let best: number | null = banner.squadId
        const point = groundPoint(event)
        if (best === null && battle && point.x > -9000) {
            let bestDistance = 6 + camera.position.distanceTo(controls.target) * .006
            battle.hash.forEachNear(point.x, point.y, bestDistance, s => {
                const d = Math.hypot(s.x - point.x, s.y - point.y)
                // 部隊を離れて逃げ出した兵は選べない。
                if (d < bestDistance && s.squadId >= 0 && soldierShown(s)) { bestDistance = d; best = s.squadId }
            })
        }
        // 中隊の小隊のユニットなら、その中隊を選ぶ。
        if (best !== null) { input.selectSquad(best); return }
        input.selectSquad(null)
        input.selectCompany(null)
    }
    const canCommand = () => gameStore.status === 'playing' || gameStore.status === 'paused'
    const down = (event: PointerEvent) => {
        focus = null // 視点を動かし始めたら部隊へのカメラ移動をやめる。
        // 開戦前（部隊編成の間）は指示を出せないが、視点は動かせる。
        const deploying = gameStore.status === 'deploying'
        if (!canCommand() && !deploying) return
        // OrbitControls normally swaps right-drag from pan to rotate when Shift is
        // held. This combination is intentionally left unassigned.
        if (event.button === 2 && event.shiftKey) {
            event.preventDefault()
            event.stopImmediatePropagation()
            return
        }
        if (event.button !== 0) return
        if (activePointer !== null) { input.reset(); activePointer = null; backgroundGesture = true; return }
        activePointer = event.pointerId
        const { squadId, companyId } = pointer(event)
        if (deploying) {
            // 自軍の旗（中隊の旗と小隊の旗）だけを掴める。それ以外は視点の操作。
            const battle = gameStore.battle
            const owner = companyId !== null ? battle?.companyById.get(companyId)?.owner : squadId !== null ? battle?.squadById.get(squadId)?.owner : undefined
            if (owner !== 'player') { backgroundGesture = true; setBackgroundGesture(true); return }
            if (companyId !== null) input.handleCompanyPointerDown(companyId, event)
            else input.handleSquadPointerDown(squadId!, event)
            return
        }
        // Decide once, before OrbitControls receives pointerdown. Crossing a banner
        // during a background drag must never turn that gesture into an order.
        // 建設場所を選んでいる間は、旗の上を押しても部隊は掴まず、その地点に建てる。
        // 中隊の小隊の旗を押したときは、その中隊の旗を押したのと同じにする。
        backgroundGesture = !!input.buildMode.value || (squadId === null && companyId === null)
        setBackgroundGesture(backgroundGesture)
        if (backgroundGesture) { pressed = { x: event.clientX, y: event.clientY }; renderer.domElement.style.cursor = 'grabbing' }
        else if (companyId !== null) input.handleCompanyPointerDown(companyId, event)
        else if (squadId !== null) input.handleSquadPointerDown(squadId, event)
    }
    const move = (event: PointerEvent) => {
        if ((!canCommand() && gameStore.status !== 'deploying') || backgroundGesture) return
        input.handleGlobalPointerMove(event)
        if (canvasEl.contains(event.target as Node) || activePointer === event.pointerId) pointer(event)
        else bannerHover = null
    }
    const up = (event: PointerEvent) => {
        if (input.contextMenu.value.visible || (!backgroundGesture && activePointer === event.pointerId)) {
            pointer(event)
            input.handleGlobalPointerUp(event)
        } else if (backgroundGesture && pressed && activePointer === event.pointerId
            && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < CLICK_TOLERANCE) {
            // 建設場所を選んでいる間は、クリックした地点に建てる。
            if (input.buildMode.value) { pointer(event); input.confirmBuild() }
            else pickSquad(event)
        }
        if (activePointer === event.pointerId || activePointer === null) endGesture()
    }
    const cancel = () => { endGesture(); input.reset(); gameStore.resumeGame() }
    canvasEl.addEventListener('pointerdown', down, true)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    const resize = () => {
        const width = canvasEl.clientWidth, height = canvasEl.clientHeight
        if (!width || !height) return
        const ratio = pixelRatio(quality, window.devicePixelRatio)
        // CSS が表示サイズを管理する。画質変更時の描画バッファの再確保は一度にまとめる。
        if (width !== canvasSize.x || height !== canvasSize.y || ratio !== renderer.getPixelRatio()) {
            renderer.setDrawingBufferSize(width, height, ratio)
            canvasSize.set(width, height)
        }
        const previousAspect = camera.aspect
        camera.aspect = width / height
        // Reserve room for the HUD without moving the orbit focus below the ground.
        camera.setViewOffset(width, height, 0, Math.round(height * .06), width, height)
        camera.updateProjectionMatrix()
        if (Math.abs(previousAspect - camera.aspect) > .01) resetCamera()
        scale = detailScale(quality, height, camera.projectionMatrix.elements[5]!)
        shadowSchedule.invalidate()
    }
    const setQuality = (level: Quality) => {
        if (quality === level) return
        quality = level
        settings = QUALITY[level]
        armyView.guardDetail = guardHD && quality !== 'low'
        armyView.unitDistance = settings.unitDistance
        sun.shadow.mapSize.setScalar(settings.shadowSize)
        sun.shadow.needsUpdate = true
        resize()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvasEl)
    resize()
    let lastTime = 0, animationTime = 0, frame = 0, destroyed = false, shadedPieces = -1
    let routeIdle: number | undefined
    const prepareRoutes = (battle: Battle) => {
        if (typeof requestIdleCallback !== 'function' || gameStore.status !== 'deploying') return
        const advance = prepareAssaultRoutes(battle)
        const work = (deadline: IdleDeadline) => {
            routeIdle = undefined
            if (destroyed || gameStore.battle !== battle || gameStore.status !== 'deploying') return
            const end = performance.now() + 2
            while (deadline.timeRemaining() > 2 && performance.now() < end) if (advance()) return
            routeIdle = requestIdleCallback(work)
        }
        routeIdle = requestIdleCallback(work)
    }
    const animate = (now: number) => {
        if (destroyed) return
        const frameStarted = performance.now()
        if (!fps.since) fps.since = now
        else if (fps.frames++, now - fps.since >= FPS_INTERVAL) {
            fpsLabel.textContent = `${Math.round(fps.frames * 1000 / (now - fps.since))} FPS`
            fps.since = now; fps.frames = 0
        }
        renderTimings.simulationMs = renderTimings.labelsMs = renderTimings.armyMs = 0
        const delta = lastTime ? Math.min((now - lastTime) / 1000, .1) : 0
        lastTime = now
        const battle = gameStore.status === 'title' ? null : gameStore.battle
        if (routeIdle !== undefined && (gameStore.status !== 'deploying' || mapReference !== gameStore.mapGrid)) {
            cancelIdleCallback(routeIdle)
            routeIdle = undefined
        }
        if (controls.enabled !== !!battle) {
            controls.enabled = !!battle
            labels.hidden = !battle
            renderer.domElement.style.visibility = battle ? '' : 'hidden'
            shadowSchedule.invalidate()
        }
        if (!battle) {
            frame = requestAnimationFrame(animate)
            return
        }
        if (!world || mapReference !== gameStore.mapGrid) {
            input.reset(); endGesture(); removeSquadLabels(); removeCompanyLabels(); removeConstructionLabels()
            pathOverlay.clear(); pathKey = ''
            // 旗や矢の初表示でシェーダーの準備を待たないよう、地形生成の前に依頼する。
            if (!world) renderer.compile(army.group, camera, scene)
            world?.destroy()
            world = createWorld(gameStore.mapGrid, battle.forts, kit, terrainPreparation.take())
            applyTheme(world.theme)
            mapReference = gameStore.mapGrid
            scene.add(world.group)
            visionShade.apply(world.group)
            terrainWarmup.start(world.treeSamples, army.group)
            buildCamps(battle.forts)
            prepareRoutes(battle)
            resetCamera()
        }
        updateFocus(delta)
        const targetBefore = controls.target.clone()
        controls.update()
        // 注視点は部隊の動ける範囲の中に留める（外へ出る分だけ、カメラごと押し戻す）。
        const clampedX = Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, controls.target.x))
        const clampedZ = Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, controls.target.z))
        if (clampedX !== controls.target.x || clampedZ !== controls.target.z) {
            const shiftX = clampedX - controls.target.x, shiftZ = clampedZ - controls.target.z
            controls.target.x += shiftX; controls.target.z += shiftZ
            camera.position.x += shiftX; camera.position.z += shiftZ
        }
        // パンで注視点が動いたら、引いたときに戻る先を忘れる。
        if (controls.target.distanceToSquared(targetBefore) > 1e-4) zoomOrigin = null
        // Keep the camera above hills when orbiting close to the terrain.
        const groundBelowCamera = world.field.heightAt(camera.position.x, camera.position.z)
        if (camera.position.y < groundBelowCamera + 12) {
            camera.position.y = groundBelowCamera + 12
            camera.lookAt(controls.target)
        }
        camera.updateMatrixWorld()
        let forestChanged = world.updateDetail(camera.position, scale, settings.grass)
        const weather = blendWeatherLook(battle.weather, weatherLook)
        atmosphere.setWeather(weather)
        atmosphere.update(camera, getNightAlpha(gameStore.dayTime) * 2, gameStore.dayTime)
        precipitation.update(camera, weather, getNightAlpha(gameStore.dayTime) * 2, delta)
        // 白く保つ霧は、夜でも薄くしない。
        if (scene.fog) mist.update(weather.mist, world.field.heightAt, scene.fog.color, getNightAlpha(gameStore.dayTime) * 2 * (1 - weather.pale), delta)
        const simulationStarted = performance.now()
        gameStore.update(delta)
        renderTimings.simulationMs = performance.now() - simulationStarted
        if (gameStore.status === 'playing') animationTime += delta * gameStore.timeScale
        const night = getNightAlpha(gameStore.dayTime) * 2
        sky.intensity = (1.7 - night * .9) * light.sunScale * weather.sky
        sun.intensity = (2.5 - night * 1.8) * light.sunScale * weather.sun
        sun.color.copy(night > .5 ? sunNight : sunDay)
        followShadow()
        world.update(animationTime)
        // 雪原はもとから白いので積もらせない。
        snowCover.value = world.mapType !== 'snowfield' ? snowCoverOf(battle.weather.snow) : 0
        // 描画中は同じ戦闘と視界を使う。兵士・矢ごとのストア参照を避ける。
        const revealed = revealAll()
        const armyFog = revealed ? undefined : {
            soldier: (s: Soldier) => playerSees(battle, s),
            at: (x: number, y: number) => isVisibleAt(battle.vision, 'player', x, y),
        }
        visionShade.update(battle.vision.masks.player, battle.vision.version, delta, night, revealed)
        // 見えなくなった敵の部隊は選択を外す。
        const pickedSquad = input.selectedSquadId.value !== null ? battle.squadById.get(input.selectedSquadId.value) : undefined
        if (pickedSquad && !squadShown(pickedSquad)) input.selectSquad(null)
        const pickedCompany = input.selectedCompanyId.value !== null ? battle.companyById.get(input.selectedCompanyId.value) : undefined
        if (pickedCompany && !companySquads(battle, pickedCompany.id).some(squadShown)) input.selectCompany(null)
        const heads = companyHeads(battle)
        for (const c of camps) {
            c.camp.updateDetail(camera.position, scale)
            c.camp.update(animationTime)
            if ('setNight' in c.camp) c.camp.setNight(night)
            const text = String(Math.ceil(c.fort.hp))
            if (c.label.textContent !== text) c.label.textContent = text
            c.label.setAttribute('aria-label', `${c.fort.owner === 'player' ? '人間軍' : '魔王軍'}の本陣 耐久${text}`)
            placeLabel(c.label, c.fort.core.x, c.fort.core.y, c.camp.labelHeight)
        }
        const labelsStarted = profile ? performance.now() : 0
        // 部隊の旗を隊長の幟の上に置く。
        const alive = new Set<number>()
        const dragging = input.dragging.value
        const preview = typeof dragging === 'number' ? input.previewCommand() : null
        const companyPreview = input.previewCompanyCommand()
        const targeting = preview?.order === 'attack' || preview?.order === 'support' || companyPreview?.order === 'attack'
        // ドラッグ中は、ポインターの下の旗（敵・味方や指示の種類に関わらず。自分の旗は除く）を光らせる。
        const drop = input.dropTarget()
        // カメラから遠い中隊は小隊の旗を隠し、中隊の旗だけにする（選んでいる小隊と、選んでいる中隊の小隊は出す）。
        const farCompanies = new Set<number>()
        for (const company of battle.companies) {
            const at = companyPosition(battle, company)
            if (camera.position.distanceTo(new THREE.Vector3(at.x, surfaceAt(at.x, at.y), at.y)) > SQUAD_LABEL_DISTANCE) farCompanies.add(company.id)
        }
        const selectedCompany = input.selectedCompanyId.value
        for (const squad of battle.squads) {
            alive.add(squad.id)
            const visual = squadLabels.get(squad.id) ?? makeSquadLabel(squad)
            // 遠い中隊は中隊旗だけにする。小隊をドラッグ中か中隊を選択中なら小隊旗も残す。
            const grouped = farCompanies.has(squad.companyId) && dragging !== squad.id
                && selectedCompany !== squad.companyId && !input.canSelectSquad(squad.id)
            if (grouped || !squadShown(squad)) { hideLabel(visual.label); continue }
            // 敵の人数・矢・疲れは分からない（戦闘が終われば公開する）。
            const secret = squad.owner !== 'player' && !revealed
            // 隊長の背の幟の少し上に掲げる。隊長が決まる前（開戦前の部隊編成の間）は部隊の兵の中心の上。
            const leader = battle.byId.get(squad.leaderId)
            // 敵の隊長が隠れていれば、見えている兵のところに掲げる。
            const at = leader && leader.state !== 'dead' && (!armyFog || armyFog.soldier(leader)) ? leader : secret && squad.lastSeen ? squad.lastSeen : membersCenter(battle.members.get(squad.id)) ?? squad.center
            if (!placeLabel(visual.label, at.x, at.y, bannerSpan(squad.type, !!leader && heads.has(leader.id))[1] + 2)) continue
            const count = secret ? '' : String(squad.count)
            if (visual.count.textContent !== count) visual.count.textContent = count
            visual.label.classList.toggle('is-selected', input.selectedSquadId.value === squad.id)
            visual.label.classList.toggle('is-hover', bannerHover === squad.id)
            visual.label.classList.toggle('is-source', dragging === squad.id)
            visual.label.classList.toggle('is-target', (input.hoverSquadId.value === squad.id && targeting) || (drop?.squadId === squad.id && dragging !== squad.id))
            // 補給に戻っている間はその旨を、弓兵は矢の残り、補給部隊は補給の残り回数、工兵は建設の進み具合、疲れていれば「疲労」を示す。
            const tired = squad.stamina < STAMINA.tiredBelow
            const site = squad.order === 'build' || squad.order === 'occupy' ? battle.constructionById.get(squad.constructionId) : undefined
            const ammoText = squad.order === 'resupply' ? '補給中'
                : [squad.maxArrows > 0 ? `矢${Math.round(squad.arrows / squad.maxArrows * 100)}%` : '', squad.maxSupplies > 0 ? `残${squad.supplies}回` : '',
                    site ? (squad.order === 'occupy' ? `占領${Math.floor(site.occupation * 100)}%` : site.complete ? '修理中' : `建設${Math.floor(site.progress * 100)}%`) : '', tired ? '疲労' : ''].filter(Boolean).join(' ')
            const shownAmmo = secret ? '' : ammoText
            if (visual.ammo.textContent !== shownAmmo) visual.ammo.textContent = shownAmmo
            visual.label.classList.toggle('low-ammo', !secret && (squad.order === 'resupply' || tired || (squad.maxArrows > 0 && squad.arrows < squad.maxArrows * .25) || (squad.maxSupplies > 0 && squad.supplies === 0)))
            visual.label.setAttribute('aria-label', `${squad.owner === 'player' ? '自軍' : '敵軍'} 第${squad.number}${TYPE_NAME[squad.type]}小隊${secret ? '' : ` ${count}人${ammoText ? ` ${ammoText}` : ''}`}`)
        }
        squadLabels.forEach((v, id) => { if (!alive.has(id)) { v.label.remove(); squadLabels.delete(id) } })
        // 中隊の旗を中隊の小隊の幟の真ん中の上に掲げる。
        const aliveCompanies = new Set<number>()
        for (const company of battle.companies) {
            const squads = companySquads(battle, company.id)
            if (!squads.length) continue
            aliveCompanies.add(company.id)
            const visual = companyLabels.get(company.id) ?? makeCompanyLabel(company)
            const shown = squads.find(squadShown)
            if (!shown) { hideLabel(visual.label); continue }
            // 敵の中隊の兵種と人数は分からない（戦闘が終われば公開する）。
            const secret = company.owner !== 'player' && !revealed
            // 中隊長の幟の上に掲げる（中隊長が決まる前は小隊の幟の真ん中の上）。敵の中隊長が隠れていれば、見えている小隊のところに掲げる。
            const head = companyLeader(battle, company)
            const seenAt = shown.lastSeen
            const at = secret && !(head && playerSees(battle, head)) && seenAt ? seenAt : companyPosition(battle, company)
            if (!placeLabel(visual.label, at.x, at.y, COMPANY_LABEL_HEIGHT)) continue
            const types = new Set(squads.map(sq => sq.type))
            const marks = TYPE_ORDER.filter(t => types.has(t)).map(t => TYPE_MARK[t]).join('')
            const name = secret ? `${company.number}中` : `${company.number}中${marks}`
            if (visual.name.textContent !== name) visual.name.textContent = name
            const total = squads.reduce((sum, sq) => sum + sq.count, 0)
            const count = secret ? '' : String(total)
            if (visual.count.textContent !== count) visual.count.textContent = count
            visual.label.classList.toggle('is-selected', selectedCompany === company.id)
            visual.label.classList.toggle('is-source', input.draggingCompany.value === company.id)
            visual.label.classList.toggle('is-hover', bannerCompanyHover === company.id)
            visual.label.classList.toggle('is-target', (input.hoverCompanyId.value === company.id && targeting) || (drop?.companyId === company.id && input.draggingCompany.value !== company.id))
            visual.label.classList.toggle('compact', !farCompanies.has(company.id))
            visual.label.setAttribute('aria-label', secret ? `敵軍 第${company.number}中隊` : `${company.owner === 'player' ? '自軍' : '敵軍'} 第${company.number}中隊（${TYPE_ORDER.filter(t => types.has(t)).map(t => TYPE_NAME[t]).join('・')}） ${squads.length}小隊 ${total}人`)
        }
        companyLabels.forEach((v, id) => { if (!aliveCompanies.has(id)) { v.label.remove(); companyLabels.delete(id) } })
        if (profile) renderTimings.labelsMs = performance.now() - labelsStarted
        // 敵の建設物は、一度認識したものだけを描く。
        const knownSites = revealed ? battle.constructions : battle.constructions.filter(site => isSiteKnown(site, 'player'))
        const sitesChanged = constructions.update(knownSites)
        if (fellingBattle !== battle) {
            if (world.regrowTrees()) forestChanged = true
            fellingBattle = battle
        }
        for (const site of knownSites) if (world.fellTrees(felledCells(site))) forestChanged = true
        if (constructions.group.children.length !== shadedPieces) { shadedPieces = constructions.group.children.length; visionShade.apply(constructions.group) }
        updateConstructionLabels(knownSites)
        // 建設場所の下見（場所選び中、または工兵を川へドラッグ中の橋）。
        const buildPlan = input.buildPreview()
            ?? (preview?.order === 'build' && preview.kind ? input.buildPreviewAt(preview.kind, input.worldMousePos.value) : null)
        constructions.preview(buildPlan)
        const ringed = new Set(input.selectedSquadId.value !== null ? [input.selectedSquadId.value] : selectedCompany !== null ? battle.companyById.get(selectedCompany)?.squadIds ?? [] : [])
        armyView.viewportHeight = canvasSize.y
        // 完成した仮設橋の床は地形と別に変化する。完成・撤去のフレームから高さを取り直す。
        armyView.surfaceKey = knownSites.some(site => site.kind === 'bridge' && site.complete) ? undefined : world.field
        army.update(battle.soldiers, battle.arrows, battle.spentArrows, surfaceAt, animationTime, battle.time, ringed, new Set(battle.squads.map(sq => sq.leaderId)), new Set(heads.keys()), armyView, armyFog, world.theme.water.frozen ? undefined : wadeAt)
        renderTimings.armyMs = army.stats.updateMs
        // Limit shadow reuse to all-LOD4 formations. Keep the full cadence
        // for close combat, projectiles and high quality.
        const overview = quality !== 'high' && army.stats.renderedSoldiers >= 1000
            && army.stats.unitLods[4] === army.stats.renderedSoldiers && !battle.arrows.length
        const moved = shadowSchedule.update(camera, sun, battle, gameStore.status, animationTime,
            revealed, sitesChanged, army.stats.shadowSoldiers + battle.arrows.length, army.stats.shadowChanged, overview)
        // Building progress invalidates the depth pass but not the tree
        // batches. Only a changed view, LOD or actual felling needs a repack.
        if (moved || forestChanged) {
            stationaryFrames = 0
            world.cullTrees?.(camera, SUN_OFFSET)
        } else if (++stationaryFrames === 3 && mergeDistantTrees && shadowHalf === SHADOW_HALF && sun.shadow.map) {
            // Use the shadow frustum from the settled view, never the previous camera position.
            world.cullTrees?.(camera, SUN_OFFSET, sun.shadow.getFrustum())
        }
        updatePaths()
        updatePlacementOverlay()
        placementOverlay.preview(input.placementPreview())
        pathOverlay.updateCamera()
        profile?.begin(now)
        const renderStarted = performance.now()
        renderer.render(scene, camera)
        renderTimings.renderSubmitMs = performance.now() - renderStarted
        renderTimings.frameCpuMs = performance.now() - frameStarted
        profile?.end(renderTimings)
        frame = requestAnimationFrame(animate)
    }
    frame = requestAnimationFrame(animate)
    return { prepareTerrain: terrainPreparation.start, resetCamera, focusSquad, focusCompany, setQuality, destroy() {
        destroyed = true
        terrainWarmup.clear()
        terrainPreparation.destroy()
        if (routeIdle !== undefined) cancelIdleCallback(routeIdle)
        cancelAnimationFrame(frame)
        observer.disconnect()
        canvasEl.removeEventListener('pointerdown', down, true)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', cancel)
        window.removeEventListener('blur', cancel)
        input.reset()
        canvasEl.removeEventListener('wheel', trackpadRotate, true)
        canvasEl.removeEventListener('wheel', zoomByWheel, true)
        canvasEl.removeEventListener('pointerdown', pinchDown, true)
        canvasEl.removeEventListener('pointermove', pinchMove, true)
        canvasEl.removeEventListener('pointerup', pinchUp, true)
        canvasEl.removeEventListener('pointercancel', pinchUp, true)
        window.removeEventListener('wheel', endZoom)
        window.removeEventListener('pointermove', endZoom)
        canvasEl.removeEventListener('wheel', cancelFocus, true)
        controls.dispose()
        camps.forEach(c => { c.camp.destroy(); c.label.remove() })
        removeSquadLabels(); removeCompanyLabels(); removeConstructionLabels()
        pathOverlay.destroy(); placementOverlay.destroy(); army.destroy(); constructions.destroy()
        if (import.meta.dev) window.removeEventListener('keydown', toggleReveal)
        world?.destroy(); kit.destroy(); visionShade.destroy(); sun.shadow.dispose(); atmosphere.destroy(); precipitation.destroy(); mist.destroy()
        if (profile) {
            profile.destroy()
            for (const key of ['__tlbPrepareTerrain', '__tlbTreeOverview', '__tlbProfile', '__tlbRenderStats', '__tlbView', '__tlbStore']) Reflect.deleteProperty(window, key)
        }
        environment.dispose(); renderer.dispose(); renderer.forceContextLoss()
        renderer.domElement.remove(); labels.remove(); fpsLabel.remove()
    } }
}
export type GameScene = Awaited<ReturnType<typeof createGameScene>>
