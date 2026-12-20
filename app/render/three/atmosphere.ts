import * as THREE from 'three'
import type { MapTheme } from './mapTheme'
import { WORLD_SCALE } from '../../game/constants'
import { WEATHER_LOOK, type WeatherLook } from './weatherLook'

/**
 * 月の出と月の入り（ゲーム内の分）。夕方に左手（初期視点から見て）の地平線から昇り、敵陣の上を横切って、明け方に右手へ沈む。
 * カメラは地平線の少し上までしか見上げられないので、空の低いところを渡る（最も高くて約9°）。
 */
const MOONRISE = 1050, MOONSET = 1830
const MOON_ARC = { lowest: -6, highest: 9, fromAzimuth: -75, toAzimuth: 75 }
/** 日の出と日の入り（ゲーム内の分）。月と同じ向きに、画面に収まる低い空を渡る。6:00ごろに地平線を越え、18:00ごろに沈む。 */
const SUNRISE = 340, SUNSET = 1100
const SUN_ARC = { ...MOON_ARC, lowest: -1, highest: 4.5 }
const DEGREE = Math.PI / 180

function arcDirectionAt(dayTime: number, rise: number, set: number, path: typeof MOON_ARC, target: THREE.Vector3) {
    const t = ((dayTime - rise + 1440) % 1440) / (set - rise)
    if (t > 1) return null
    const arc = Math.sin(Math.PI * t)
    const elevation = (path.lowest + (path.highest - path.lowest) * arc) * DEGREE
    const azimuth = (path.fromAzimuth + (path.toAzimuth - path.fromAzimuth) * t) * DEGREE
    return target.set(Math.cos(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.sin(azimuth) * Math.cos(elevation))
}

/** dayTime のときの月の方角。月が出ていなければ null。 */
/** 砂嵐の霞の色。 */
const DUST = new THREE.Color(0xc9a77a)
/** 夜の濃霧の霞の色（少し暗めの灰色）。 */
const PALE_NIGHT = new THREE.Color(0x6f767c)

export function moonDirectionAt(dayTime: number, target = new THREE.Vector3()) {
    return arcDirectionAt(dayTime, MOONRISE, MOONSET, MOON_ARC, target)
}

/** dayTime のときの太陽の方角。太陽が出ていなければ null。 */
export function sunDirectionAt(dayTime: number, target = new THREE.Vector3()) {
    return arcDirectionAt(dayTime, SUNRISE, SUNSET, SUN_ARC, target)
}

/** Horizon and distance haze use the same color so the landscape has no visible edge. */
export function createAtmosphere(scene: THREE.Scene, initial: MapTheme['sky']) {
    const dayHorizon = new THREE.Color(), nightHorizon = new THREE.Color()
    // 霞の濃さは戦場の倍率で割り、戦場全体を見渡したときの霞み方をそろえる。
    const fog = new THREE.FogExp2(0xffffff, initial.fog / WORLD_SCALE)
    scene.fog = fog
    const geometry = new THREE.SphereGeometry(10000, 32, 16)
    const material = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
            night: { value: 0 }, horizon: { value: new THREE.Color() },
            dayZenith: { value: new THREE.Color() }, nightZenith: { value: new THREE.Color() },
            dayCloud: { value: new THREE.Color() }, nightCloud: { value: new THREE.Color() }, cloudAmount: { value: .2 }, overcast: { value: 0 },
            moonDirection: { value: new THREE.Vector3(1, 0, 0) }, moonColor: { value: new THREE.Color() }, moonGlow: { value: new THREE.Color() }, moon: { value: 0 },
            sunDirection: { value: new THREE.Vector3(1, 0, 0) }, sunColor: { value: new THREE.Color() }, sunGlow: { value: new THREE.Color() }, sunUp: { value: 0 },
        },
        vertexShader: `
            varying vec3 direction;
            void main() {
                direction = position;
                vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
                gl_Position = clip.xyww;
            }`,
        fragmentShader: `
            varying vec3 direction; uniform float night; uniform vec3 horizon;
            uniform vec3 dayZenith; uniform vec3 nightZenith; uniform vec3 dayCloud; uniform vec3 nightCloud; uniform float cloudAmount; uniform float overcast;
            uniform vec3 moonDirection; uniform vec3 moonColor; uniform vec3 moonGlow; uniform float moon;
            uniform vec3 sunDirection; uniform vec3 sunColor; uniform vec3 sunGlow; uniform float sunUp;
            void main() {
                vec3 dir = normalize(direction);
                vec3 zenith = mix(dayZenith, nightZenith, night);
                vec3 sky = mix(horizon, zenith, smoothstep(0.0, .8, dir.y));
                float cloud = sin(dir.x * 16.0 + sin(dir.z * 10.0)) * sin(dir.z * 23.0 + dir.x * 4.0);
                cloud = smoothstep(.35, .9, cloud) * smoothstep(.0, .2, dir.y) * (1.0 - smoothstep(.3, .7, dir.y));
                sky = mix(sky, mix(dayCloud, nightCloud, night), cloud * cloudAmount);
                // 曇りの空: 天頂ほど厚い雲の灰色になり、地平線は霞の色に溶ける。
                vec3 deck = mix(dayCloud, nightCloud, night) * .78;
                sky = mix(sky, mix(horizon, deck, smoothstep(0.0, .45, dir.y)), overcast);
                float clearSky = 1.0 - overcast;
                if (sunUp > 0.0) {
                    float d = dot(dir, sunDirection);
                    float disc = smoothstep(.99853, .99873, d);
                    float halo = pow(max(d, 0.0), 400.0) * .7 + pow(max(d, 0.0), 40.0) * .25;
                    float visible = sunUp * (1.0 - smoothstep(0.0, .6, night)) * smoothstep(-.02, .02, dir.y) * clearSky;
                    sky += sunGlow * halo * 1.6 * visible * (1.0 - disc);
                    // 明るい昼の空に溶けないよう、白く飛ぶくらいに明るくする。
                    sky = mix(sky, sunColor * 4.0, disc * visible * (1.0 - cloud * cloudAmount * 1.5));
                }
                if (moon > 0.0) {
                    float d = dot(dir, moonDirection);
                    // Large, low moon: a disc with darker maria and a wide halo.
                    float disc = smoothstep(.99682, .99702, d);
                    vec3 side = normalize(cross(moonDirection, vec3(0.0, 1.0, 0.0)));
                    vec3 up = cross(side, moonDirection);
                    vec2 p = vec2(dot(dir, side), dot(dir, up)) * 36.0;
                    float maria = .5 + .5 * sin(p.x * 2.1 + sin(p.y * 1.7)) * sin(p.y * 2.6 - p.x * .8);
                    vec3 face = moonColor * (.78 + .3 * maria);
                    float halo = pow(max(d, 0.0), 300.0) * .55 + pow(max(d, 0.0), 60.0) * .18;
                    float visible = moon * smoothstep(0.0, .4, night) * smoothstep(-.02, .02, dir.y) * clearSky;
                    sky += moonGlow * halo * visible * (1.0 - disc);
                    sky = mix(sky, face, disc * visible * (1.0 - cloud * cloudAmount * 1.5));
                }
                gl_FragColor = vec4(sky, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
            }`,
    })
    const sky = new THREE.Mesh(geometry, material)
    // Draw at far depth after opaque terrain, before transparent water and haze.
    // Early depth rejection skips the atmospheric shader behind the landscape.
    sky.frustumCulled = false; sky.renderOrder = 20
    scene.add(sky)
    const u = material.uniforms
    let hasMoon = false, hasSun = false, fogDensity = initial.fog
    let look: WeatherLook = WEATHER_LOOK.clear
    const gray = new THREE.Color()
    const setTheme = (theme: MapTheme['sky']) => {
        dayHorizon.set(theme.dayHorizon); nightHorizon.set(theme.nightHorizon)
        u.dayZenith!.value.set(theme.dayZenith); u.nightZenith!.value.set(theme.nightZenith)
        u.dayCloud!.value.set(theme.dayCloud); u.nightCloud!.value.set(theme.nightCloud); u.cloudAmount!.value = theme.cloudAmount
        hasMoon = !!theme.moon
        if (theme.moon) { u.moonColor!.value.set(theme.moon.color); u.moonGlow!.value.set(theme.moon.glow) }
        hasSun = !!theme.sun
        if (theme.sun) { u.sunColor!.value.set(theme.sun.color); u.sunGlow!.value.set(theme.sun.glow) }
        fogDensity = theme.fog
        fog.density = fogDensity * look.fog / WORLD_SCALE
        if (scene.background instanceof THREE.Color) scene.background.copy(dayHorizon)
    }
    setTheme(initial)
    /** 天候の見た目を変える（地形の見た目を変えたあとも、そのまま掛かる）。 */
    const setWeather = (next: WeatherLook) => {
        look = next
        fog.density = fogDensity * look.fog / WORLD_SCALE
        u.overcast!.value = look.overcast
    }
    return { setTheme, setWeather, update(camera: THREE.Camera, night: number, dayTime: number) {
        sky.position.copy(camera.position)
        u.night!.value = night
        u.moon!.value = hasMoon && moonDirectionAt(dayTime, u.moonDirection!.value) ? 1 : 0
        u.sunUp!.value = hasSun && sunDirectionAt(dayTime, u.sunDirection!.value) ? 1 : 0
        fog.color.copy(dayHorizon).lerp(nightHorizon, night)
        // 天候が悪いほど、霞の色は同じ明るさの灰色に寄る。
        if (look.haze > 0) {
            const l = fog.color.r * .3 + fog.color.g * .55 + fog.color.b * .15
            fog.color.lerp(gray.setRGB(l, l, l), look.haze)
        }
        // 砂嵐では、霞と地平線が舞い上がった砂の色になる（夜は暗い砂色）。
        if (look.dust > 0) fog.color.lerp(gray.copy(DUST).multiplyScalar(1 - night * .75), look.dust)
        // 濃霧は夜でも白く見せる（暗い霞のままだと、霧が黒い膜になって見分けられない）。
        if (look.pale > 0) fog.color.lerp(PALE_NIGHT, look.pale * night)
        u.horizon!.value.copy(fog.color)
    }, destroy() { sky.removeFromParent(); geometry.dispose(); material.dispose(); scene.fog = null } }
}
