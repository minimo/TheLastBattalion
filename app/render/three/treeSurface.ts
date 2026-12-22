import * as THREE from 'three'
import { createNoise2D } from 'simplex-noise'
import { createMulberry32 } from '../../game/random'

/** 幹の縦割れ、節の黒い斑点と根元に残る苔。周方向は同じ模様につなぐ。 */
export function barkMap() {
    const noise = createNoise2D(createMulberry32(3478)), random = createMulberry32(41393)
    const w = 256, h = 512
    const pixels = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const u = x / w, v = y / h
        const grain = (frequency: number, height: number, twist = 0) =>
            noise(u * frequency + twist, v * height) * (1 - u) + noise((u - 1) * frequency + twist, v * height) * u
        const warp = grain(4, 10), plates = grain(13, 16, warp * .6)
        const fissure = Math.abs(grain(37, 13, warp + .42 * plates))
        const scar = grain(8, 45) + grain(20, 97) * .58 + grain(49, 162) * .28
        const moss = Math.max(0, 1 - 5 * v + .4 * plates + .28 * warp)
        const value = (185 + 27 * plates + 13 * warp + 56 * (random() - .5)
            - 92 * Math.max(0, 1 - 5 * fissure) - 113 * THREE.MathUtils.smoothstep(scar, .58, 1.1))
        const k = (y * w + x) * 4
        pixels[k] = value * (1 - .54 * moss)
        pixels[k + 1] = value * (.96 - .39 * moss)
        pixels[k + 2] = value * (.88 - .48 * moss)
        pixels[k + 3] = 255
    }
    const map = new THREE.DataTexture(new Uint8Array(pixels.buffer), w, h)
    map.colorSpace = THREE.SRGBColorSpace
    map.wrapS = THREE.RepeatWrapping
    map.generateMipmaps = true
    map.magFilter = THREE.LinearFilter
    map.minFilter = THREE.LinearMipmapLinearFilter
    map.anisotropy = 4
    map.needsUpdate = true
    return map
}

/** 房の中で枝を二段に分け、葉一枚ごとに向きと日当たりを変える。針葉は枝先に向けて束ねる。 */
export function drawSpray(ctx: CanvasRenderingContext2D, pine: boolean) {
    const random = createMulberry32(3641)
    const stem = (x: number, y: number, u: number, v: number, w: number) => {
        ctx.strokeStyle = pine ? '#57412b' : '#73613a'
        ctx.lineWidth = w
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(u, v); ctx.stroke()
    }
    const shades = pine ? ['#365334', '#47613c', '#688045', '#889951', '#a2b567']
        : ['#63723b', '#82934e', '#96a754', '#b2bd69', '#cfcc7c']
    const axis = (y: number) => 256 + Math.sin(y * .028) * 6
    for (let y = 512; y > 46; y -= 8) stem(axis(y), y, axis(y - 8), y - 8, 1 + y * .009)
    const rows = pine ? 23 : 13
    for (let i = 0; i < rows; i++) for (const sign of [-1, 1]) {
        const t = i / rows, y = 502 - 398 * t - random() * 17
        const span = (85 - t * 27) * (.64 + .36 * random()) * (i === rows - 1 ? .51 : 1)
        const dy = 41 + random() * 27
        const x = axis(y)
        stem(x, y, x + sign * span, y - dy, pine ? 2 : 2.6)
        const count = pine ? 12 : 6
        for (let j = 0; j < count; j++) {
            const f = (j + .2) / count
            const xx = x + sign * span * f, yy = y - dy * f
            const a = sign * (j % 2 ? .22 : 1.41) + .38 * (random() - .5)
            const length = (pine ? 34 : 29) * (.5 + .55 * random())
            const dx = Math.sin(a) * length, lift = Math.cos(a) * length
            stem(xx, yy, xx + dx, yy - lift, 1.3)
            const n = pine ? 12 : 5
            for (let b = 0; b < n; b++) {
                const along = (b + .8) / n
                const angle = a + (b % 2 ? 1 : -1) * (.44 + .73 * random()) * (1.16 - .51 * along)
                const leaf = (pine ? 12 : 17) * (.62 + random() * .54)
                const light = Math.floor(random() * 2.9 + along + .84 * t)
                ctx.save()
                ctx.translate(xx + dx * along, yy - lift * along)
                ctx.rotate(angle)
                ctx.fillStyle = shades[light]!
                ctx.beginPath(); ctx.ellipse(0, -leaf * .43, leaf * (pine ? .103 : .32), leaf * .61, 0, 0, Math.PI * 2); ctx.fill()
                if (!pine) {
                    ctx.strokeStyle = '#d2cd845c'; ctx.lineWidth = 1
                    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -leaf * .91); ctx.stroke()
                }
                ctx.restore()
            }
        }
    }
}

/** 森の広葉樹は枝先を丸く覆う。個々の葉まで描き、房の間には空が透ける隙間を残す。 */
export function drawWoodlandCrown(ctx: CanvasRenderingContext2D) {
    const random = createMulberry32(0x378f)
    const palette = ['#414e37', '#5a6d40', '#718849', '#8a9955', '#a2b35e', '#bcc976', '#d6dc92']
    const stem = (x: number, y: number, tx: number, ty: number, width: number) => {
        ctx.strokeStyle = '#564735'
        ctx.lineWidth = width
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke()
    }
    // 付け根から伸びる数本の太枝を、重なり方の違う小枝に分ける。
    const clusters = []
    stem(256, 512, 250, 419, 6)
    stem(250, 419, 232, 372, 4)
    stem(250, 419, 280, 372, 4)
    for (let i = 0; i < 11; i++) {
        const a = i * 2.4, r = Math.sqrt((i + .5) / 11)
        const x = 256 + Math.cos(a) * 153 * r, y = 224 + Math.sin(a) * 131 * r
        const joint = 256 + Math.sign(x - 256) * 24
        stem(joint, 372, x, y, 2)
        for (let j = 0; j < 8; j++) {
            const turn = j * 2.4 + a, reach = 22 + 43 * random()
            const tx = x + Math.cos(turn) * reach, ty = y + Math.sin(turn) * reach
            stem(x, y, tx, ty, 1.8)
            clusters.push({ x: tx, y: ty, light: random() * 1.5 + (390 - ty) / 205 })
        }
    }
    // 奥の濃い葉、手前の新葉の順で重ねる。葉の向きに沿って葉脈と片面の照りを入れる。
    clusters.sort((a, b) => a.light - b.light)
    for (const cluster of clusters) {
        for (let i = 0; i < 9; i++) {
            const a = random() * Math.PI * 2, length = 14 + 31 * random()
            const dx = Math.cos(a) * length, dy = Math.sin(a) * length
            const { x, y, light } = cluster
            stem(x, y, x + dx, y + dy, 1.3)
            for (let k = 0; k < 6; k++) {
                const t = (k + 1) / 6, size = 6 + random() * 8
                const tone = Math.min(6, Math.floor(light + t + random() * 3))
                ctx.save()
                ctx.translate(x + t * dx, y + t * dy)
                ctx.rotate(a + Math.PI / 2 + (k % 2 ? .85 : -.85) + .64 * (random() - .5))
                ctx.fillStyle = palette[tone]!
                ctx.beginPath()
                ctx.moveTo(0, 0); ctx.lineTo(-size * .39, -size * .47); ctx.lineTo(-size * .21, -size * .87)
                ctx.lineTo(0, -size); ctx.lineTo(size * .37, -size * .66); ctx.lineTo(size * .27, -size * .29)
                ctx.fill()
                ctx.strokeStyle = '#dae49970'; ctx.lineWidth = .86
                ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -size * .88); ctx.stroke()
                ctx.restore()
            }
        }
    }
}
