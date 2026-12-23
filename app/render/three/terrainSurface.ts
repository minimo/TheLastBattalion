import * as THREE from 'three'
import { createMulberry32 } from '../../game/random'
import type { MapTheme } from './mapTheme'

/**
 * 地面・野営地・川で共用する繰り返し模様。R は土の濃淡、G は石の割れ目と粒、
 * BA は凹凸の傾き。描画時の差分サンプリングを省くため、起動時に一度だけ計算する。
 */
export function createSurfaceDetail() {
    const size = 512
    const random = createMulberry32(0x6a31)
    const height = new Float32Array(size * size)
    const pixels = new Uint8ClampedArray(size * size * 4)
    // 格子の端で反対側の値を参照し、継ぎ目のない高さを合成する。
    for (const [cells, weight] of [[8, .36], [16, .25], [32, .18], [64, .13], [128, .08]] as const) {
        const lattice = Float32Array.from({ length: cells * cells }, random)
        const step = size / cells
        for (let y = 0; y < size; y++) {
            const row = Math.floor(y / step), a = row * cells, b = ((row + 1) % cells) * cells
            const v = (y % step) / step, fy = v * v * (3 - 2 * v)
            for (let x = 0; x < size; x++) {
                const left = Math.floor(x / step), right = (left + 1) % cells
                const u = (x % step) / step, fx = u * u * (3 - 2 * u)
                const top = lattice[a + left]! * (1 - fx) + lattice[a + right]! * fx
                const bottom = lattice[b + left]! * (1 - fx) + lattice[b + right]! * fx
                height[y * size + x]! += weight * (top * (1 - fy) + bottom * fy)
            }
        }
    }
    const at = (x: number, y: number) => height[((y + size) % size) * size + (x + size) % size]!
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4
        const h = at(x, y), grain = random() - .5
        const seam = Math.max(0, 1 - Math.abs(h - .5) * 26)
        pixels[i] = h * 255 + grain * 58
        pixels[i + 1] = 145 - seam * 112 + grain * 106
        pixels[i + 2] = 128 + (at(x - 1, y) - at(x + 1, y)) * 1480
        pixels[i + 3] = 128 + (at(x, y - 1) - at(x, y + 1)) * 1480
    }
    const texture = new THREE.DataTexture(new Uint8Array(pixels.buffer), size, size)
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.generateMipmaps = true
    texture.magFilter = THREE.LinearFilter
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.needsUpdate = true
    return texture
}

/** 既存の面の座標から模様を引く。戦場の区画・詳細度の境界でも位置がずれない。 */
export function createGroundMaterial(detail: THREE.Texture, floor: THREE.Texture, camp?: { color: number; halfDepth: number }) {
    const material = new THREE.MeshLambertMaterial({ vertexColors: !camp, color: camp?.color ?? 0xffffff })
    material.customProgramCacheKey = () => camp ? 'camp-soil' : 'terrain-soil'
    material.onBeforeCompile = shader => {
        shader.uniforms.surfaceDetail = { value: detail }
        shader.uniforms.floorDetail = { value: floor }
        if (camp) shader.uniforms.campFront = { value: camp.halfDepth }
        shader.vertexShader = (camp ? '' : 'attribute vec3 cover; varying vec3 vCover;\n') + 'varying vec4 vSoil;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            vSoil = vec4(position, normal.y);
            ${camp ? '' : 'vCover = cover;'}`)
        shader.fragmentShader = 'varying vec4 vSoil; uniform sampler2D surfaceDetail, floorDetail;\n'
            + (camp ? 'uniform float campFront;\n' : 'varying vec3 vCover;\n')
            + shader.fragmentShader.replace('#include <map_fragment>', `
                vec2 soilXZ = vSoil.xz;
                vec4 grains = texture2D(surfaceDetail, soilXZ / 78.0);
                vec2 broadUV = mat2(.8, .6, -.6, .8) * soilXZ;
                vec4 patches = texture2D(surfaceDetail, (broadUV + vec2(.37, -.52) * vSoil.y) / 337.0);
                float soil = grains.r - .5 + (patches.r - .5) * .72;
                vec2 slope = grains.ba - .5;
                // 小石と落ち葉は近距離でだけ見える。緩い歪みで繰り返しを崩す。
                vec2 floorUV = (soilXZ + .64 * patches.r + .36 * grains.r) / 16.;
                vec4 grit = texture2D(floorDetail, floorUV);
                ${camp ? '' : 'grit = mix(vec4(.47, 0., .5, .5), grit, vCover.x);'}
                vec4 clods = texture2D(surfaceDetail, broadUV / 13.);
                float crumb = grit.r - .47 + .46 * (clods.r - .5);
                float warmth = grit.g;
                ${camp ? `
                // 正門から続く轍。地表のむらで輪郭を崩し、門外は草地へなじませる。
                float lane = abs(soilXZ.y + 5.0 * (patches.r - .5) + soil);
                float rut = 1.0 - smoothstep(.4, 1.9 + fwidth(lane), abs(lane - 3.4));
                float worn = 1.0 - smoothstep(7.0, 18.0, lane + 5.0 * soil);
                float outside = soilXZ.x - campFront;
                float edge = max((lane - 13.0) / 29.0, outside / 56.0) + 1.25 * soil;
                if (outside > 0.0 && edge > 1.0) discard;
                float verge = smoothstep(.0, .98, edge) * smoothstep(-4., 7., outside);
                diffuseColor.rgb *= mix(vec3(1.0), vec3(.35, .68, .41), verge * (1.0 - worn));
                diffuseColor.rgb *= .83 + soil * .82 + .15 * worn - rut * .25 + (grains.g - .5) * .22;
                slope *= .34;
                warmth *= .54;` : `
                float rock = max(1.0 - smoothstep(.67, .94, vSoil.w), smoothstep(90.0, 270.0, vSoil.y));
                float wet = 1.0 - smoothstep(.15, 3.8, vSoil.y + soil * 2.0);
                diffuseColor.rgb *= .47 + soil * .32 + (grains.g + patches.g - 1.0) * (.07 + .24 * rock);
                diffuseColor.rgb *= mix(vec3(1.), vec3(.56, .65, .7), wet);
                slope *= .28 + rock * .53;
                float meadow = vCover.x * (1. - rock) * (1. - wet);
                // この後に地形ごとの頂点色が乗るので、土は草地に対する倍率で指定する。
                float track = (1. - smoothstep(5., 10., abs(vCover.z * 32.) + (1. - vCover.y) * 64. + 4. * soil + 1.7 * crumb)) * meadow;
                float bare = smoothstep(-.06, .21, soil + .31 * crumb + .36 * (clods.r - .5)) * meadow;
                vec3 earth = vec3(.66, .30, .32) * (1. + .87 * soil);
                diffuseColor.rgb = mix(diffuseColor.rgb, earth, max(track, bare * .61));
                diffuseColor.rgb *= 1. + .28 * track;
                warmth *= meadow * (1. - .72 * track);`}
                diffuseColor.rgb *= max(.26, 1. + 1.32 * crumb + .19 * (clods.g - .5));
                diffuseColor.rgb *= mix(vec3(1.), vec3(1.53, .91, .55), warmth);
                slope += .63 * (grit.ba - .5) + .28 * (clods.ba - .5);
            `).replace('#include <normal_fragment_maps>', `
                normal = normalize(normal + mat3(viewMatrix) * vec3(slope.x, 0., slope.y));`)
    }
    return material
}

/** 同じ凹凸を異なる向き・速度で重ね、光と空の反射を揺らす。氷は静止させる。 */
export function createWaterMaterial(water: MapTheme['water'], detail: THREE.Texture) {
    const time = { value: 0 }
    const material = new THREE.MeshStandardMaterial({
        color: water.color, roughness: water.roughness, metalness: water.metalness,
        transparent: true, opacity: water.frozen ? 1 : water.opacity - .09,
    })
    material.customProgramCacheKey = () => water.frozen ? 'ice' : 'river'
    material.onBeforeCompile = shader => {
        shader.uniforms.surfaceDetail = { value: detail }
        shader.uniforms.riverTime = time
        shader.vertexShader = 'varying vec2 vRiver;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            vRiver = position.xz;`)
        shader.fragmentShader = 'varying vec2 vRiver; uniform sampler2D surfaceDetail; uniform float riverTime;\n'
            + shader.fragmentShader.replace('#include <normal_fragment_maps>', water.frozen ? `
                vec4 ice = texture2D(surfaceDetail, vRiver / 214.0);
                diffuseColor.rgb *= .95 + .35 * (ice.r - .5) + .28 * (1.0 - ice.g);
                normal = normalize(normal + mat3(viewMatrix) * vec3(ice.b - .5, 0., ice.a - .5) * .045);` : `
                vec2 swell = texture2D(surfaceDetail, vRiver * vec2(.003, .008) + riverTime * vec2(.004, -.019)).ba - .5;
                vec2 crossUV = mat2(.8, .6, -.6, .8) * vRiver;
                vec2 chop = texture2D(surfaceDetail, crossUV * vec2(.005, .013) + riverTime * vec2(-.008, -.024)).ba - .5;
                vec2 tilt = (swell + chop * .55) * vec2(.19, .39);
                normal = normalize(normal + mat3(viewMatrix) * vec3(tilt.x, 0., tilt.y));`)
    }
    return { material, update(seconds: number) { time.value = seconds } }
}
