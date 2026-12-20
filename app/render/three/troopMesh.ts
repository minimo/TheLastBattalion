import * as T from 'three'
import { B, point as v, sides, type TroopRig } from './troopRig'

// Albedo in sRGB, roughness and metalness. Trim and cloth keep their
// faction colours even on the smallest silhouette.
const finishes = {
    steel: [0x8293a2, 0.38, 0.62],
    light: [0xc5cdd1, 0.3, 0.67],
    iron: [0x475463, 0.5, 0.59],
    mail: [0x373d45, 0.64, 0.42],
    bronze: [0xb48d54, 0.43, 0.6],
    brass: [0xe1bb74, 0.39, 0.56],
    charcoal: [0x23242d, 0.82, 0.1],
    leather: [0x633f30, 0.74, 0],
    hide: [0x935e3d, 0.68, 0],
    boot: [0x35292a, 0.76, 0],
    blue: [0x254981, 0.78, 0],
    navy: [0x203766, 0.46, 0.12],
    ivory: [0xe6dfbd, 0.54, 0.08],
    linen: [0xb5a585, 0.86, 0],
    oak: [0x845235, 0.69, 0],
    yew: [0x553628, 0.7, 0],
    red: [0x932f24, 0.75, 0],
    wine: [0x591e25, 0.62, 0.08],
    rust: [0x734936, 0.53, 0.32],
    olive: [0x777344, 0.75, 0],
    moss: [0x718150, 0.82, 0],
    skin: [0xad7350, 0.76, 0],
    shadow: [0x13151b, 0.88, 0],
    eye: [0xe19338, 0.42, 0.05],
    horn: [0xdecba2, 0.68, 0],
    fur: [0x46434a, 0.86, 0],
    ash: [0x706d69, 0.87, 0],
    grey: [0x9c9284, 0.85, 0],
    bay: [0x754434, 0.71, 0],
    mane: [0x2e2529, 0.91, 0],
    padded: [0x524139, 0.8, 0],
} as const
type Finish = keyof typeof finishes
const rgb = Object.fromEntries(Object.entries(finishes).map(([key, [hex]]) => [key, new T.Color(hex)])) as Record<
    Finish,
    T.Color
>
// 4 x 4 colourless material atlas shared with banners and arrows.
const tiles: Record<Finish, number> = {
    steel: 1,
    light: 5,
    iron: 2,
    mail: 3,
    bronze: 4,
    brass: 4,
    charcoal: 9,
    leather: 8,
    hide: 8,
    boot: 8,
    blue: 9,
    navy: 1,
    ivory: 7,
    linen: 9,
    oak: 10,
    yew: 10,
    red: 9,
    wine: 1,
    rust: 6,
    olive: 14,
    moss: 14,
    skin: 13,
    shadow: 12,
    eye: 12,
    horn: 7,
    fur: 11,
    ash: 11,
    grey: 11,
    bay: 15,
    mane: 11,
    padded: 8,
}
type P = T.Vector3
type Ring = [number, number, number, number, number] // centre, width and depth radii

export function buildTroop(r: TroopRig) {
    const texcoords: number[] = [],
        positions: number[] = [],
        normals: number[] = [],
        joints: number[] = [],
        colors: number[] = [],
        surface: number[] = [],
        index: number[] = []
    const ranges: { start: number; count: number }[] = []
    let level = 0,
        n = 0,
        limb = 0,
        bone = 0,
        fine = false,
        near = false,
        field = false,
        tiny = false
    const { human, orc, goblin, rider, wolf, bow, pike, pack, wide: w, rise, lean, shoulderY: sy } = r
    const team = human ? 'blue' : 'red',
        dark = human ? 'navy' : 'wine',
        metal = human ? 'steel' : 'iron',
        trim = human ? 'bronze' : 'rust'
    const skin = human ? 'skin' : orc ? 'olive' : 'moss'
    const heavy = pike || r.type === 'infantry' || r.type === 'cavalry'
    const uniform = heavy ? metal : pack ? 'padded' : bow ? 'leather' : 'mail'
    const up = v(0, 1, 0),
        front = v(0, 0, 1)
    function vertex(p: P, normal: P, finish: Finish, ao = 1) {
        const i = positions.length / 3
        const tile = tiles[finish]
        // Rest-space projection keeps grain attached to the moving equipment.
        const u = 0.5 + 0.44 * Math.sin(0.021 * p.x + 0.013 * p.z),
            t = 0.5 + 0.44 * Math.sin(0.021 * p.y - 0.009 * p.z)
        texcoords.push(Math.round((65535 * ((tile % 4) + u)) / 4), Math.round((65535 * (3 - Math.floor(tile / 4) + t)) / 4))
        positions.push(p.x * r.scale, p.y * r.scale, p.z * r.scale)
        normal.normalize()
        normals.push(normal.x, normal.y, normal.z)
        joints.push(bone, 0, 0)
        // Soft cavity shade in bind space, primarily under the chin, belt,
        // shoulder plates and saddle. Keep the same values through LOD changes.
        const y = p.y - rise
        const under = (center: number, span: number) => Math.max(0, 1 - Math.abs(y - center) / span)
        if (bone === B.chest) ao *= 1 - 0.34 * under(140, 14) - 0.21 * under(91, 9)
        if (bone === B.head) ao *= 1 - 0.27 * under(144, 10) - 0.18 * under(156, 4)
        if (bone === B.hip || bone === B.hip + 3) ao *= 1 - 0.36 * under(74, 19)
        if (bone === B.mount || bone === B.muzzle) ao *= 0.74 + 0.26 * Math.max(0, Math.min(1, (p.y - 86) / 51))
        if (bone >= B.limb) ao *= 1 - 0.35 * Math.max(0, Math.min(1, (p.y - 78) / 31))
        ao *= 0.9 + 0.1 * normal.y
        const c = rgb[finish],
            [, rough, metalness] = finishes[finish]
        colors.push(Math.round(c.r * ao * 65535), Math.round(c.g * ao * 65535), Math.round(c.b * ao * 65535))
        surface.push(Math.round(255 * rough), Math.round(255 * metalness))
        return i
    }
    function face(points: P[], color: Finish, other = false) {
        const normal = points[1]!.clone().sub(points[0]!).cross(points[2]!.clone().sub(points[0]!)).normalize()
        const ids = points.map((p) => vertex(p, normal, color))
        for (let i = 2; i < ids.length; i++) index.push(ids[0]!, ids[i - 1]!, ids[i]!)
        if (other) face([...points].reverse(), color)
    }
    // Swept sections follow their local axis. Use separate normals on cap seams.
    function sweep(rows: Ring[], color: Finish, count: number, x: P, y: P, z: P, caps = true) {
        let prev: number[] = []
        for (let j = 0; j < rows.length; j++) {
            const [cx, cy, cz, a, b] = rows[j]!,
                lo = rows[Math.max(0, j - 1)]!,
                hi = rows[Math.min(rows.length - 1, j + 1)]!
            const length = Math.max(0.001, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]))
            const ids: number[] = [],
                ring: P[] = []
            for (let i = 0; i < count; i++) {
                const angle = ((i + (count === 3 ? 0 : 0.5)) * Math.PI * 2) / count
                const u = Math.sin(angle),
                    q = Math.cos(angle)
                const p = v(cx, cy, cz)
                    .addScaledVector(x, a * u)
                    .addScaledVector(z, b * q)
                const tilt = ((lo[3] - hi[3]) * u * u + (lo[4] - hi[4]) * q * q) / length
                const normal = x.clone().multiplyScalar(u).addScaledVector(z, q).addScaledVector(y, tilt)
                ring.push(p)
                ids.push(vertex(p, normal, color, 0.89 + (0.09 * j) / (rows.length - 1)))
            }
            if (j)
                for (let i = 0; i < count; i++) {
                    const k = (i + 1) % count
                    index.push(prev[i]!, prev[k]!, ids[k]!, prev[i]!, ids[k]!, ids[i]!)
                }
            if (caps && (j === 0 || j === rows.length - 1)) face(j ? ring : ring.reverse(), color)
            prev = ids
        }
    }
    const loft = (rows: Ring[], c: Finish, m = n, caps = true) => sweep(rows, c, m, v(1, 0, 0), up, front, caps)
    function rod(a: P, b: P, ra: number, rb: number, c: Finish, m = limb, caps = false) {
        const y = b.clone().sub(a).normalize(),
            x = y
                .clone()
                .cross(Math.abs(y.z) > 0.94 ? up : front)
                .normalize(),
            z = x.clone().cross(y)
        sweep(
            [
                [a.x, a.y, a.z, ra, ra],
                [b.x, b.y, b.z, rb, rb],
            ],
            c,
            m,
            x,
            y,
            z,
            caps,
        )
    }
    function oval(p: P, a: number, b: number, d: number, c: Finish, m = limb) {
        const { x, y, z } = p
        const rows: Ring[] = []
        const rings = fine ? 6 : near ? 4 : 3
        for (let i = 0; i <= rings; i++) {
            const t = (i / rings - 0.5) * 2.88
            rows.push([x, y + b * Math.sin(t), z, a * Math.cos(t), d * Math.cos(t)])
        }
        loft(rows, c, m)
    }
    function block(p: P, a: number, b: number, d: number, c: Finish) {
        const { x, y, z } = p
        loft(
            [
                [x, y - b, z, a * 1.414, d * 1.414],
                [x, y + b, z, a * 1.414, d * 1.414],
            ],
            c,
            4,
        )
    }
    function strap(a: P, b: P, width: number, c: Finish) {
        const dx = b.x - a.x,
            dy = b.y - a.y,
            k = width / Math.hypot(dx, dy),
            u = v(dy * k, -dx * k, 0)
        face([a.clone().add(u), b.clone().add(u), b.clone().sub(u), a.clone().sub(u)], c)
    }
    function ring(y: number, z: number, a: number, b: number, h: number, c: Finish) {
        loft(
            [
                [0, y, z, a, b],
                [0, y + h, z, a, b],
            ],
            c,
            n,
            false,
        )
    }
    function studs(y: number, z: number, width: number, c: Finish) {
        if (fine)
            for (const s of sides)
                for (let i = 1; i <= 3; i++) oval(v((s * i * width) / 3, y, z - i * i * 0.47), 0.72, 0.72, 0.75, c, 4)
    }
    function head() {
        bone = B.head
        const y = rise,
            z = lean + 5,
            visor = human && heavy,
            hood = bow || pack || r.type === 'scout'
        const a = human ? 11 : goblin ? 14 : 15
        const crown = hood ? dark : metal
        if (!human && !field)
            for (const side of sides) {
                if (goblin)
                    face(
                        [v(9 * side, y + 148, z + 5), v(30 * side, y + 169, z - 3), v(11 * side, y + 161, z + 6)],
                        skin,
                        true,
                    )
                else if (heavy || !hood)
                    face(
                        [v(10 * side, y + 156, z + 5), v(24 * side, y + 177, z), v(11 * side, y + 166, z + 5)],
                        'horn',
                        true,
                    )
                if (orc)
                    face(
                        [v(side * 4, y + 142, z + 20), v(side * 10, y + 154, z + 19), v(side * 9, y + 143, z + 19)],
                        'horn',
                        true,
                    )
            }
        if (tiny) {
            loft(
                [
                    [0, y + 144, z, a, 14],
                    [0, y + 164, z, a * 1.25, 17],
                    [0, y + 175, z - 2, a * 0.6, 8],
                ],
                crown,
                3,
            )
            if (!human) face([v(-a, y + 145, z + 11), v(a, y + 145, z + 11), v(0, y + 164, z + 19)], skin)
            return
        }
        loft(
            [
                [0, y + 144, z - 2, a + 2, 14],
                [0, y + 158, z - 2, a + 2, 16],
                [0, y + 169, z - 3, a, 14],
                [0, y + 175, z - 4, hood ? 6 : 4, 5],
            ],
            crown,
            n,
        )
        if (visor) {
            loft(
                [
                    [0, y + 145, z + 2, 9, 12],
                    [0, y + 154, z + 3, 12, 16],
                    [0, y + 160, z + 2, 12, 16],
                ],
                'iron',
                n,
            )
            ring(y + 156, z + 3, 12.6, 16.7, 3.4, 'shadow')
            if (field) {
                ring(y + 159.4, z, 13.7, 20, 1.6, 'bronze')
                for (const s of sides)
                    for (let i = 1; i <= (near ? 4 : 2); i++) {
                        const x = i * s * 2
                        strap(
                            v(x, y + 149, z + 18 - 0.055 * x * x),
                            v(x, y + 153.7, z + 19.9 - 0.055 * x * x),
                            0.53,
                            'shadow',
                        )
                    }
                strap(v(0, y + 154, z + 20), v(0, y + 166, z + 17), 1.2, 'light')
            }
        } else {
            const jaw = human ? 7 : orc ? 13 : 9
            loft(
                [
                    [0, y + 141, z + 8, jaw * 0.7, 6],
                    [0, y + 147, z + 8, jaw, 11],
                    [0, y + 158, z + 7, a * 0.87, 10],
                    [0, y + 164, z + 5, a * 0.72, 8],
                ],
                skin,
                n,
            )
            if (field) {
                const snout = z + (human ? 21 : 24)
                face([v(-3, y + 151, z + 16), v(0, y + 151, snout), v(0, y + 159, z + 17)], skin)
                face([v(0, y + 151, snout), v(3, y + 151, z + 16), v(0, y + 159, z + 17)], skin)
                if (human && bow)
                    loft(
                        [
                            [0, y + 136, z + 5, 12, 14],
                            [0, y + 144, z + 9, 11, 13],
                            [0, y + 152, z + 9, 10, 11],
                        ],
                        'navy',
                        n,
                    )
                else if (human)
                    loft(
                        [
                            [0, y + 140, z + 9, 4, 5],
                            [0, y + 145, z + 10, 7.6, 10.2],
                            [0, y + 148, z + 10, 8, 9.4],
                        ],
                        'mane',
                        limb,
                    )
                else {
                    loft(
                        [
                            [0, y + 140, z + 10, jaw * 0.8, 9],
                            [0, y + 146, z + 11, jaw, 11],
                            [0, y + 150, z + 11, jaw * 0.9, 9],
                        ],
                        skin,
                        n,
                    )
                    strap(v(-6, y + 147, z + 21), v(6, y + 147, z + 21), 0.74, 'shadow')
                }
            }
            for (const s of sides) {
                if (!human) {
                    const tip = v(s * (goblin ? 31 : 22), y + (goblin ? 169 : 161), z - 2)
                    rod(v(s * 10, y + 155, z + 3), tip, 5, 0.36, skin, limb)
                    rod(
                        v(s * 7, y + 143, z + 19),
                        v(s * 8, y + (orc ? 156 : 151), z + 23),
                        orc ? 2.6 : 1.8,
                        0.24,
                        'horn',
                        limb,
                    )
                }
                if (field) {
                    const x = s * (human ? 4.2 : 6.1)
                    strap(v(x - s * 2.5, y + 155, z + 17), v(x + s * 2.8, y + 155.7, z + 15), 1.2, 'shadow')
                    rod(v(s * 1, y + 156.6, z + 17), v(s * (a * 0.73), y + 159, z + 14), 1.6, 2.1, skin, limb)
                    if (near) {
                        oval(v(x, y + 155.3, z + 16.9), 1.15, 0.49, 0.57, human ? 'linen' : 'eye', 5)
                        if (fine) oval(v(x, y + 155.3, z + 17.35), 0.4, 0.43, 0.3, 'shadow', 4)
                        rod(
                            v(x * 0.7, y + 157, z + 17.6),
                            v(x * 1.72, y + 158.1, z + 15),
                            0.85,
                            0.47,
                            human ? 'mane' : 'shadow',
                            4,
                        )
                        if (human && !bow) rod(v(s * 0.2, y + 149, z + 19), v(s * 6, y + 147, z + 17), 1.1, 0.85, 'mane', 5)
                    }
                }
            }
            if (hood && field) {
                for (const s of sides) rod(v(s * 10, y + 146, z + 9), v(s * 10.5, y + 162, z + 9), 3, 2.5, team, limb)
                strap(v(-12, y + 161, z + 14), v(12, y + 161, z + 14), 2, team)
            }
        }
        if (!hood && field) {
            ring(y + 161, z - 1, a + 3.2, 18.2, 1.9, trim)
            if (human && rider) rod(v(0, y + 174, z), v(0, y + 172, z - 28), 6, 1.5, team)
            if (orc)
                for (const s of sides) {
                    rod(v(s * 12, y + 160, z), v(s * 22, y + 168, z - 3), 5, 3, 'horn')
                    rod(v(s * 22, y + 168, z - 3), v(s * 23, y + 178, z + 5), 3, 0.2, 'horn')
                }
            if (near) studs(y + 162, z + 17, 10, 'brass')
        }
    }
    function body() {
        bone = B.chest
        const y = rise
        if (!tiny) {
            loft(
                [
                    [0, y + (rider ? 81 : 67), -1, 23 * w, 17],
                    [0, y + 94, 0, 19 * w, 14],
                    [0, y + 104, 1, 18 * w, 14],
                ],
                dark,
                n,
            )
            if (field) {
                for (const s of sides) {
                    const x = s * 8 * w
                    face(
                        [
                            v(x - 7 * w, y + 69, 16),
                            v(x + 7 * w, y + 69, 16),
                            v(x + 6 * w, y + 95, 14),
                            v(x - 6 * w, y + 95, 14),
                        ],
                        team,
                    )
                }
                ring(y + 92, 1, 20.5 * w, 16, 6, 'boot')
                block(v(0, y + 95, 17), 4, 3, 1, 'bronze')
                if (near) {
                    block(v(0, y + 95, 18), 2.7, 1.9, 1, 'leather')
                    for (const s of sides) {
                        block(v(s * 16 * w, y + 90, 11), 5, 6, 4, 'leather')
                        block(v(s * 16 * w, y + 93, 15), 5, 2, 0.9, 'hide')
                        oval(v(s * 16 * w, y + 92, 16), 0.8, 0.8, 0.8, 'brass', 4)
                    }
                }
            }
        }
        if (!field) {
            face([v(-15 * w, y + 68, 16), v(15 * w, y + 68, 16), v(16 * w, y + 99, 17), v(-16 * w, y + 99, 17)], team)
        }
        const chest: Ring[] = [
            [0, y + (tiny ? 70 : 96), 0, 21 * w, 16],
            [0, sy - 9, lean, 26 * w, 20],
            [0, sy + 10, lean + 2, 12 * w, 13],
        ]
        if (field) chest.splice(1, 0, [0, y + 109, lean * 0.56, 19 * w, 15], [0, sy - 15, lean, 24 * w, 19])
        if (near) chest.splice(chest.length - 1, 0, [0, sy + 1, lean + 1, 23 * w, 16])
        loft(chest, uniform, n)
        if (near) {
            // Overlapping fauld lames, quilted skirt and asymmetric buckles.
            for (const s of sides)
                for (let j = 0; j < 3; j++) {
                    const x = s * (14 + j) * w,
                        k = y + 87 - j * 5
                    face(
                        [v(x - 6 * w, k - 5, 15), v(x + 6 * w, k - 4, 15), v(x + 5 * w, k + 1, 14), v(x - 5 * w, k, 14)],
                        heavy ? (j % 2 ? 'iron' : metal) : dark,
                    )
                }
            if (!heavy)
                for (const s of sides) {
                    strap(v(s * 5, y + 99, 16), v(s * 6, y + 116, lean + 20), 0.62, 'hide')
                    rod(v(s * 15, sy - 3, lean + 15), v(s * 20, sy - 6, lean + 12), 3, 2, 'bronze', 5, true)
                }
        }
        if (!tiny) {
            ring(sy + 3, lean + 2, 16 * w, 17, 7, heavy ? 'mail' : team)
            if (field) {
                ring(sy + 9, lean + 3, 15.4 * w, 16, 2, heavy ? trim : dark)
                if (heavy) {
                    for (let i = 0; i < (near ? 3 : 1); i++) {
                        const k = i * 4.5
                        loft(
                            [
                                [0, y + 98 + k, 3 + i, 20 * w + i, 15.6 + i],
                                [0, y + 103 + k, 4 + i, 21 * w + i, 16.4 + i],
                            ],
                            i % 2 ? 'iron' : metal,
                            n,
                            false,
                        )
                    }
                    ring(sy - 6, lean, 26 * w, 20, 1.7, trim)
                    studs(sy - 4, lean + 20, 14, trim)
                }
                strap(v(-16 * w, sy + 1, lean + 17), v(3, y + 114, lean + 21), 3.2, 'leather')
                strap(v(3, y + 114, lean + 21), v(16 * w, y + 98, 11), 3.2, 'leather')
                if (near) {
                    strap(v(-7 * w, sy - 7, lean + 20), v(-3 * w, sy - 11, lean + 21), 3.7, 'bronze')
                    if (!heavy)
                        for (let i = 0; i < 4; i++) ring(y + 100 + i * 4, 3 + i, 20 * w + i, 15.6 + i, 0.79, 'padded')
                }
            }
        }
        if (!pack) {
            const end = y + (rider ? 68 : 47)
            const cape: Ring[] = [
                [0, end, -27, 27 * w, 5],
                [0, y + 102, -18, 22 * w, 5],
                [0, sy + 4, lean - 11, 22 * w, 6],
            ]
            if (tiny) {
                face(
                    [v(-27 * w, end, -27), v(27 * w, end, -27), v(20 * w, sy + 5, lean - 10), v(-20 * w, sy + 5, lean - 10)],
                    team,
                    true,
                )
            } else {
                loft(cape, team, n, false)
                if (field) ring(end, -27, 27.5 * w, 5.5, 2.2, human ? 'ivory' : 'rust')
                if (near)
                    for (const s of sides) {
                        rod(v(s * 17 * w, sy, lean - 12), v(s * 23 * w, end, -29), 3.2, 4, dark, 5)
                        rod(v(s * 6 * w, sy, lean - 15), v(s * 10 * w, end, -31), 3, 3.5, team, 5)
                    }
            }
        }
    }
    function legs() {
        r.legs.forEach(({ hip, knee, ankle }, i) => {
            bone = B.hip + i * 3
            rod(hip, knee.clone().lerp(hip, -0.09), 11 * w, 7.6 * w, heavy ? metal : 'padded')
            if (near) {
                rod(
                    hip.clone().lerp(knee, 0.46),
                    hip.clone().lerp(knee, 0.8),
                    10 * w,
                    9 * w,
                    heavy ? 'iron' : 'leather',
                    limb,
                    true,
                )
                const { x, y, z } = knee
                loft(
                    [
                        [x, y - 6, z, 6.5 * w, 7],
                        [x, y, z + 2, 9 * w, 10],
                        [x, y + 5, z + 1, 8.3 * w, 9.5],
                        [x, y + 8, z, 7 * w, 7],
                    ],
                    heavy ? metal : 'leather',
                    limb,
                )
                rod(v(x, y - 2, z + 3), v(x, y + 1, z + 3), 8.9 * w, 9 * w, heavy ? 'iron' : 'boot', limb)
            }
            bone++
            rod(
                knee.clone().lerp(ankle, -0.13),
                ankle.clone().lerp(knee, -0.08),
                8 * w,
                5.3 * w,
                heavy ? (field ? 'iron' : metal) : 'boot',
            )
            if (field) {
                rod(
                    knee.clone().lerp(ankle, 0.12),
                    ankle.clone().lerp(knee, 0.08),
                    8.3 * w,
                    5.9 * w,
                    heavy ? metal : 'leather',
                )
                rod(knee.clone().lerp(ankle, 0.12), knee.clone().lerp(ankle, 0.19), 8.6 * w, 8.6 * w, trim)
                if (near) {
                    for (const t of [0.35, 0.79])
                        rod(
                            knee.clone().lerp(ankle, t),
                            knee.clone().lerp(ankle, t + 0.06),
                            w * (9.2 - 3 * t),
                            w * (9 - 3 * t),
                            'boot',
                        )
                }
            }
            bone++
            const { x, y, z } = ankle
            if (!tiny || !rider) {
                const foot: Ring[] = [
                    [x, y - 9, z + 6, 7.7, 16],
                    [x, y + 4, z + 1, 6.7, 9],
                ]
                if (field) foot.splice(1, 0, [x, y - 4, z + 6, 7.9, 16])
                loft(foot, 'boot', limb, !tiny)
                if (near) {
                    loft(
                        [
                            [x, y - 7, z + 11, 7.6, 12],
                            [x, y - 3, z + 11, 7.4, 11],
                            [x, y, z + 7, 6.4, 8],
                        ],
                        heavy ? metal : 'leather',
                        limb,
                    )
                    rod(v(x, y + 2, z), v(x, y + 4, z), 7.4, 7.2, trim)
                }
            }
        })
    }
    function shield() {
        const x = -26 * w
        const board = (a: number, y: number, d = 0) => v(x + a, y, 53 - 0.011 * a * a + 0.13 * a + d)
        const m = tiny ? 2 : field ? 6 : 4
        for (let i = 0; i < m; i++) {
            const a = (2 * i) / m - 1,
                b = (2 * (i + 1)) / m - 1
            const corner = (u: number, top: boolean, d = 0) =>
                board(u * 27, top ? 151 - 10 * Math.abs(u) : 57 + 16 * Math.abs(u), d)
            const [l, h, j, k] = [corner(a, false), corner(b, false), corner(b, true), corner(a, true)] as [P, P, P, P]
            face([l, h, j, k], dark)
            face([corner(a, true, -4), corner(b, true, -4), corner(b, false, -4), corner(a, false, -4)], 'oak')
            if (!tiny) {
                for (const top of [true, false]) {
                    const left = corner(a, top, 0.35),
                        right = corner(b, top, 0.35)
                    const lift = v(0, top ? -3 : 3, 0.3)
                    face([left, right, right.clone().add(lift), left.clone().add(lift)], trim, true)
                    if (field) face([left, right, corner(b, top, -4), corner(a, top, -4)], trim, true)
                }
            }
        }
        for (const s of sides) {
            if (!tiny) {
                rod(board(s * 26, 73), board(s * 26, 141), 2.2, 2.2, trim)
                if (near) for (let i = 0; i < 6; i++) oval(board(s * 24, 79 + i * 11, 2), 0.95, 0.95, 0.9, 'brass', 4)
            }
            const top = board(s * 19, 127, 4),
                mid = board(s * 3, 114, 4),
                base = board(s * 4, 96, 4)
            face([top, mid, base], human ? 'ivory' : 'horn', true)
            if (field)
                face([board(s * 16, 113, 4), board(s * 5, 98, 4), board(s * 5, 90, 4)], human ? 'ivory' : 'horn', true)
        }
        face([board(-3, 124, 4), board(0, 75, 4), board(3, 124, 4)], 'brass')
        if (field) {
            face([board(-5, 127, 4), board(0, 121, 4), board(5, 127, 4), board(0, 137, 4)], 'brass')
            rod(board(0, 98, -8), board(0, 125, -8), 3, 3, 'leather')
        }
    }
    function roundShield() {
        const center = v(-30, 108, 52),
            m = tiny ? 6 : n * 2
        const pt = (i: number, a: number, d: number) =>
            v(center.x + a * Math.cos((i * 2 * Math.PI) / m), 108 + a * Math.sin((i * 2 * Math.PI) / m), 52 + d)
        for (let i = 0; i < m; i++) {
            face([v(center.x, 108, 58), pt(i, 34, 0), pt(i + 1, 34, 0)], dark, true)
            if (!tiny) face([pt(i, 31, 1), pt(i, 35, 1), pt(i + 1, 35, 1), pt(i + 1, 31, 1)], 'rust')
            if (near && i % 2 === 0) oval(pt(i, 33, 1), 1.3, 1.3, 1.4, 'bronze', 4)
        }
        if (!tiny) oval(v(center.x, 108, 57), 11, 11, 8, 'iron')
        for (const s of sides) face([pt(0, 16 * s, 7), pt(0, 23 * s, 7), v(center.x, 82, 58)], 'horn', true)
    }
    function shaft(hand: P) {
        const pitch = rider ? 0.1 : 0.23
        const at = (t: number, x = 0, y = 0) => hand.clone().add(v(x, pitch * t + y, t))
        const len = rider ? 212 : 192
        rod(at(-81), at(len), 2.35, 1.65, 'oak', tiny ? 3 : limb)
        const tip = at(len + 30)
        if (!tiny) rod(at(len - 7), at(len + 6), 3.2, 2.2, 'iron')
        for (const s of sides) {
            const edge = at(len + 10, s * 5, 0)
            face([at(len), edge, tip], s < 0 ? 'light' : 'steel', true)
            if (near) face([at(len, 0, 2), edge, tip], s < 0 ? 'steel' : 'light', true)
        }
        if (!tiny) face([at(len - 11), at(len - 28), at(len - 54, 0, -23)], team, true)
        if (field) {
            rod(at(-19), at(21), 2.8, 2.8, 'boot')
            rod(at(-84), at(-73), 2, 2.8, 'iron')
            for (const t of [-19, 17, len - 14]) rod(at(t), at(t + 3), 3, 3, 'bronze')
        }
    }
    function axe(hand: P) {
        const pos = (t: number, z = 0) => hand.clone().add(v(0, t, 0.28 * t + z))
        rod(pos(-25), pos(45), 2.9, 2.5, 'oak')
        const tool = r.type === 'engineer'
        if (tool) {
            if (!tiny) {
                block(pos(38), 5, 6, 13, metal)
                block(pos(38, 12), 5.7, 6.6, 3, 'light')
            } else rod(pos(38, -13), pos(38, 13), 6, 7, metal, 4, true)
            if (field) rod(pos(28), pos(34), 4, 4, trim)
        } else {
            const edge = (s: number, t: number, d: number) => pos(t, d).add(v(3 * s, 0, 0))
            for (const s of sides) {
                face([edge(s, 36, -7), edge(s, 23, 23), edge(s, 54, 19), edge(s, 46, -7)], 'iron', true)
                face([edge(s, 23, 23), pos(20, 27), pos(57, 24), edge(s, 54, 19)], 'light', true)
            }
            if (field) block(pos(40), 5, 6, 6, 'rust')
        }
    }
    function longbow() {
        const hand = r.arms[0]!.hand
        const at = (dy: number, dz: number) => hand.clone().add(v(0, dy, dz))
        for (const s of sides) {
            bone = B.left + 2
            const end = at(s * 70, -23),
                mid = at(s * 38, -6)
            rod(hand, mid, 2.1, 1.7, 'oak')
            rod(mid, end, 1.8, 1.05, 'yew')
            if (field) {
                rod(at(s * 32, -5), mid, 2.5, 2.2, 'bronze')
                rod(at(s * 64, -20), end, 1.8, 1.3, 'horn')
            }
            bone = B.string + (s > 0 ? 1 : 0)
            if (!tiny) rod(end, r.arms[1]!.hand, 0.37, 0.37, 'linen', 3)
        }
        bone = B.arrow
        if (!tiny) {
            const end = v(-11, 144, 90)
            rod(r.arms[1]!.hand, end, 0.71, 0.66, 'ivory', 3)
            if (field) rod(end, v(-12, 144, 97), 2.1, 0.1, 'light', 4)
        }
        bone = B.chest
        rod(v(12, 87, -25), v(28, 147, -17), 7, 10, 'leather')
        if (field) rod(v(26, 141, -18), v(28, 147, -17), 10.8, 11, 'bronze')
        if (!tiny)
            for (let i = 0; i < (near ? 6 : 3); i++) {
                const p = v(22 + i * 2.5, 144, -17 + (i % 2) * 4)
                const tip = p.clone().add(v(3 + i, 14 + ((i * 7) % 11), -2))
                rod(p, tip, 1, 1, 'oak', 3)
                rod(tip.clone().lerp(p, 0.42), tip, 2, 1.2, 'ivory', 3)
            }
    }
    function load() {
        bone = B.chest
        loft(
            [
                [0, 77, -28, 25, 16],
                [0, 137, -22, 27, 17],
            ],
            'hide',
            tiny ? 4 : n,
        )
        rod(v(-32, 144, -20), v(32, 144, -20), 11, 11, team, tiny ? 3 : n, !tiny)
        if (!tiny) {
            for (const s of sides) {
                rod(v(s * 13, 77, -44), v(s * 13, 138, -39), 2.2, 2.2, 'boot', 4)
                rod(v(s * 14, 136, lean - 15), v(s * 14, sy + 5, lean + 10), 3, 3, 'hide', 4)
                rod(v(s * 14, sy + 5, lean + 10), v(s * 18, 105, lean + 17), 2.7, 2.7, 'hide', 4)
                if (field) {
                    rod(v(s * 15, 144, -20), v(s * 19, 144, -20), 11.8, 11.8, 'boot', n)
                    block(v(s * 13, 109, -44), 3, 3, 2, 'brass')
                    block(v(s * 25, 97, -27), 6, 11, 10, 'leather')
                }
            }
            if (near) {
                block(v(0, 121, -39), 20, 10, 3, 'leather')
                for (const s of sides) rod(v(s * 32, 144, -20), v(s * 33, 144, -20), 6, 6, dark, n, true)
            }
        }
        bone = B.right + 2
        const hand = r.arms[1]!.hand
        rod(v(hand.x, 7, hand.z + 14), v(hand.x, 138, hand.z - 4), 1.85, 2.2, 'oak')
        if (field) rod(v(hand.x, 135, hand.z - 4), v(hand.x, 141, hand.z - 4), 3, 2.2, 'bronze')
    }
    function arms() {
        r.arms.forEach(({ shoulder, elbow, hand }, i) => {
            bone = B.left + i * 3
            rod(shoulder, elbow.clone().lerp(shoulder, -0.19), 11 * w, 7.6 * w, heavy ? 'mail' : team)
            if (!tiny) {
                const { x, y, z } = shoulder
                loft(
                    [
                        [x, y - 10, z, 15 * w, 15],
                        [x, y, z, 14 * w, 15],
                        [x, y + 8, z, 8 * w, 9],
                    ],
                    heavy ? metal : dark,
                    limb,
                )
                if (field) {
                    loft(
                        [
                            [x, y - 11, z, 15.5 * w, 15.6],
                            [x, y - 8, z, 15.3 * w, 15.6],
                        ],
                        trim,
                        limb,
                        false,
                    )
                    if (orc && heavy)
                        rod(
                            shoulder.clone().add(v((i * 2 - 1) * 6, 3, 0)),
                            shoulder.clone().add(v((i * 2 - 1) * 17, 17, 0)),
                            4,
                            0.3,
                            'horn',
                        )
                }
                if (near) {
                    rod(
                        shoulder.clone().lerp(elbow, 0.41),
                        shoulder.clone().lerp(elbow, 0.56),
                        12 * w,
                        12.3 * w,
                        heavy ? metal : 'leather',
                        limb,
                        true,
                    )
                    oval(elbow, 8 * w, 8, 9, 'iron')
                }
            }
            bone++
            rod(elbow.clone().lerp(hand, -0.1), hand, 7.8 * w, 5 * w, heavy ? metal : skin)
            if (field) {
                rod(elbow.clone().lerp(hand, 0.3), hand.clone().lerp(elbow, 0.13), 8 * w, 6 * w, heavy ? 'iron' : 'leather')
                rod(hand.clone().lerp(elbow, 0.21), hand.clone().lerp(elbow, 0.13), 6.6 * w, 6.5 * w, trim)
            }
            bone++
            if (!tiny) oval(hand, 6 * w, 6.7, 6.5, 'boot')
            if (near)
                for (let j = -1; j <= 1; j++)
                    rod(
                        hand.clone().add(v(-4, j * 2, 4)),
                        hand.clone().add(v(4, j * 2, 4)),
                        1.8,
                        1.6,
                        heavy ? 'iron' : 'leather',
                        4,
                    )
        })
        bone = B.left + 2
        if (pike) shield()
        if (r.type === 'infantry') roundShield()
        bone = B.right + 2
        if (pike || r.type === 'cavalry') shaft(r.arms[1]!.hand)
        if (r.type === 'infantry' || r.type === 'engineer') axe(r.arms[1]!.hand)
        if (bow) longbow()
        if (pack) load()
        if (r.type === 'engineer') {
            bone = B.chest
            rod(v(-28, 73, -29), v(31, 146, -18), 2.5, 2.5, 'oak')
            rod(v(18, 151, -18), v(44, 132, -18), 5, 1, 'iron')
            if (!tiny) block(v(0, 93, -27), 14, 11, 5, 'hide')
        }
    }
    function mount() {
        const coat = wolf ? 'fur' : 'bay',
            hair = wolf ? 'ash' : 'mane'
        bone = B.mount
        // Longitudinal sections from the haunches to the breast.
        const barrel: Ring[] = [
            [0, 109, -83, 20, 23],
            [0, 114, -55, 37, 37],
            [0, 111, 14, 34, wolf ? 31 : 38],
            [0, 116, 52, 36, 36],
            [0, 119, 78, 21, 25],
        ]
        if (near) barrel.splice(2, 0, [0, 111, -25, 35, 35])
        sweep(tiny ? [barrel[0]!, barrel[1]!, barrel[3]!, barrel[4]!] : barrel, coat, n, v(1, 0, 0), front, v(0, -1, 0))
        const poll = v(0, wolf ? 152 : 180, wolf ? 96 : 87)
        rod(v(0, 119, 47), poll, 32, wolf ? 25 : 18, coat, n)
        if (!tiny) {
            rod(v(0, 115, 0), v(0, 115, -40), 40, 37, team, n, true)
            if (near)
                for (const s of sides) {
                    const x = s * 38
                    for (const y of [92, 98]) rod(v(x, y, -40), v(x, y, 0), 1.7, 1.7, y === 92 ? trim : dark, 5)
                    rod(v(x, 132, 2), v(s * 45, 76, 8), 1.5, 1.6, 'boot', 5)
                    rod(v(s * 45, 76, -2), v(s * 45, 76, 20), 2, 2, 'iron', 5)
                    rod(v(s * 29, 127, 52), v(s * 9, 93, 77), 3.5, 3.5, 'leather', 5)
                }
            rod(v(0, 118, 14), v(0, 118, -19), 39, 39, 'leather', n, true)
            rod(v(0, 141, 45), poll.clone().add(v(0, 5, -7)), 15, 10, hair, limb)
            if (field) {
                for (const s of sides) {
                    strap(v(s * 38, 142, 0), v(s * 37, 91, 0), 3, 'boot')
                    block(v(s * 31, 130, -42), 9, 13, 14, 'leather')
                    block(v(s * 35, 135, -42), 7, 6, 15, 'hide')
                    if (wolf)
                        for (let i = 0; i < 4; i++)
                            rod(v(22 * s, 145 - i * 4, 80 - i * 7), v(31 * s, 133 - i * 5, 62 - i * 7), 10, 1, 'ash')
                }
                rod(v(0, 132, 61), v(0, 137, 66), 32, 31, dark, n)
            }
        }
        if (tiny)
            for (const s of sides)
                face([v(s * 38, 139, -41), v(s * 38, 89, -41), v(s * 38, 89, 6), v(s * 38, 139, 6)], team, true)
        bone = B.muzzle
        const nose = v(0, wolf ? 137 : 146, wolf ? 138 : 125)
        if (tiny) rod(poll, nose, 23, 11, coat, 4, true)
        else {
            oval(poll, 21, 24, 24, coat, n)
            rod(poll, nose, 21, 12, wolf ? 'ash' : coat, n)
            oval(nose, 13, 13, 15, wolf ? 'charcoal' : 'mane', limb)
            if (field) {
                rod(nose.clone().lerp(poll, 0.19), nose.clone().lerp(poll, 0.29), 16, 17, 'boot', n)
                rod(poll.clone().lerp(nose, 0.07), poll.clone().lerp(nose, 0.17), 24, 24, trim, n)
            }
        }
        for (const s of sides) {
            if (wolf && field) {
                rod(poll.clone().add(v(s * 10, 5, 0)), poll.clone().add(v(s * 25, -21, -13)), 14, 2, 'ash')
                rod(poll.clone().add(v(s * 11, 4, 4)), poll.clone().add(v(s * 28, -6, -13)), 12, 1, 'fur')
            }
            rod(
                poll.clone().add(v(s * 12, 12, 0)),
                poll.clone().add(v(s * 17, wolf ? 43 : 35, -5)),
                wolf ? 10 : 6,
                0.7,
                hair,
                limb,
            )
            if (!tiny) {
                const eye = poll.clone().add(v(s * 16, 2, 17))
                oval(eye, 3.8, 3, 4, 'shadow', 5)
                if (field) {
                    rod(eye.clone().add(v(0, 3, -6)), eye.clone().add(v(1, 2, 4)), 3, 1.4, coat, 5)
                    oval(eye.clone().add(v(s * 2, 0, 3)), 1.7, 1.25, 1.5, wolf ? 'eye' : 'bay', 4)
                    rod(nose.clone().add(v(s * 13, 4, 0)), v(s * 10, 174, 39), 1.2, 1.2, 'boot', 4)
                    rod(poll.clone().add(v(s * 19, 5, 3)), nose.clone().add(v(s * 13, 7, 0)), 2.1, 1.8, 'leather', 4)
                    if (wolf) rod(nose.clone().add(v(s * 9, -4, 4)), nose.clone().add(v(s * 10, -15, 5)), 3, 0.35, 'horn')
                    if (near) oval(nose.clone().add(v(s * 7, 3, 12)), 2.3, 3.4, 2, 'shadow', 5)
                }
            }
        }
        bone = B.tail
        const root = v(0, 127, -72),
            bend = v(0, 91, wolf ? -133 : -97)
        rod(root, bend, 9, wolf ? 17 : 12, hair)
        rod(bend, v(3, wolf ? 65 : 39, wolf ? -161 : -112), wolf ? 17 : 12, 2, hair)
        r.limbs.forEach(({ hip, joint, foot }, i) => {
            bone = B.limb + 3 * i
            const hind = i >= 2,
                side = i % 2 ? 1 : -1
            if (field) {
                const knee = hip
                    .clone()
                    .lerp(joint, 0.47)
                    .add(v(side * 1, -2, hind ? (wolf ? 24 : 19) : wolf ? -7 : 5))
                rod(hip, knee, 20, hind ? 16 : 12, coat)
                rod(knee, joint.clone().lerp(hip, -0.08), hind ? 16 : 12, 7.4, coat)
                oval(knee, hind ? 16 : 12, 14, hind ? 17 : 12, coat)
            } else rod(hip, joint.clone().lerp(hip, -0.08), wolf ? 16 : 18, 8, coat)
            if (!tiny) {
                if (field) oval(hip, 18, 27, 22, coat)
                if (field) oval(joint, 9, 11, 10, hair)
            }
            bone++
            if (field) {
                const pastern = joint
                    .clone()
                    .lerp(foot, 0.77)
                    .add(v(0, -1, wolf ? -7 : -4))
                rod(joint, pastern, 7.8, 5, coat)
                rod(pastern, foot, 6.5, 6, wolf ? 'ash' : coat)
                oval(pastern, 6.5, 8, 7, hair)
            } else rod(joint, foot, 8, wolf ? 6 : 5, coat)
            if (field) rod(foot, foot.clone().lerp(joint, 0.32), 7.5, 6, wolf ? 'ash' : 'mane')
            bone++
            const { x, z } = foot
            loft(
                [
                    [x, 0, z + 4, wolf ? 11 : 9, wolf ? 16 : 11],
                    [x, 13, z, 7, 8],
                ],
                wolf ? 'fur' : 'charcoal',
                limb,
                !tiny,
            )
            if (near && wolf) for (const t of [-1, 0, 1]) oval(v(x + t * 5, 4, z + 13), 4, 4, 6, 'ash', 5)
        })
    }
    for (level = 0; level < 5; level++) {
        const start = index.length
        fine = level === 0
        near = level <= 1
        field = level <= 2
        tiny = level === 4
        n = [12, 8, 6, 4, 4][level]!
        limb = [8, 6, 4, 3, 3][level]!
        if (rider) mount()
        body()
        head()
        arms()
        legs()
        ranges.push({ start, count: index.length - start })
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new T.Uint16BufferAttribute(texcoords, 2, true))
    geometry.setAttribute(
        'normal',
        new T.Int16BufferAttribute(
            normals.map((a) => Math.round(a * 32767)),
            3,
            true,
        ),
    )
    geometry.setAttribute('color', new T.Uint16BufferAttribute(colors, 3, true))
    geometry.setAttribute('guardSurface', new T.Uint8BufferAttribute(surface, 2, true))
    geometry.setAttribute('guardJoints', new T.Uint8BufferAttribute(joints, 3))
    geometry.setIndex(index)
    geometry.name = r.name
    return { geometry, ranges }
}
