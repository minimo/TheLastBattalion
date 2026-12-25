import * as T from 'three'
import { demonHead } from './demonHead'
import { mountMesh } from './mountMesh'
import { humanHead } from './humanHead'
import { B, lanceLength, lanceSlope, satchel, point as v, sides, staffTip, type TroopRig } from './troopRig'

// Albedo in sRGB, roughness and metalness. Trim and cloth keep their
// faction colours even on the smallest silhouette.
const finishes = {
    steel: [0x8293a2, 0.43, 0.68],
    light: [0xc5cdd1, 0.3, 0.67],
    iron: [0x475463, 0.55, 0.64],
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
    skin: [0xad7350, 0.65, 0],
    lip: [0x8c4b3b, 0.6, 0],
    stubble: [0x463332, 0.87, 0],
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
export type Finish = keyof typeof finishes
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
    lip: 13,
    stubble: 11,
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
export type Ring = [number, number, number, number, number] // centre, width and depth radii

export type MeshSurface = {
    patch: (rows: P[][], color: Finish, shade?: number[], closed?: boolean) => void
    face: (points: P[], color: Finish, other?: boolean) => void
    rod: (a: P, b: P, ra: number, rb: number, color: Finish, count?: number, caps?: boolean) => void
}

// The preview/export tools request all five levels. In battle a buffer only
// needs the levels sharing its material, plus the last range for shadows.
export function buildTroop(r: TroopRig, levels: readonly number[] = [0, 1, 2, 3, 4]) {
    const textured = levels.some((lod) => lod < 2)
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
    const { human, orc, rider, bow, pike, pack, wide: w, rise, lean, shoulderY: sy } = r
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
        if (textured) {
            const tile = tiles[finish]
            // Rest-space projection keeps grain attached to the moving equipment.
            // Keep mail linear to avoid stretching the links at the shoulder.
            const u =
                finish === 'mail'
                    ? 0.5 + 0.46 * T.MathUtils.clamp((p.x + 0.36 * p.z) / 40, -1, 1)
                    : 0.5 + 0.44 * Math.sin(0.027 * p.x + 0.016 * p.z)
            const t =
                finish === 'mail'
                    ? 0.5 + 0.46 * T.MathUtils.clamp((p.y - rise - 113 - 0.22 * p.z) / 48, -1, 1)
                    : 0.5 + 0.44 * Math.sin(0.026 * (p.y - rise - 109) - 0.012 * p.z)
            texcoords.push(
                Math.round((65535 * ((tile % 4) + u)) / 4),
                Math.round((65535 * (3 - Math.floor(tile / 4) + t)) / 4),
            )
        }
        positions.push(p.x * r.scale, p.y * r.scale, p.z * r.scale)
        normal.normalize()
        normals.push(normal.x, normal.y, normal.z)
        joints.push(bone)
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
        // Bake edge polish, buried seams and cloth valleys into existing
        // channels. The same finish survives when the texture drops out.
        const leather = finish === 'boot' || finish === 'leather' || finish === 'hide'
        const armor = finish === 'steel' || finish === 'iron' || finish === 'bronze'
        const exposed = Math.max(0, normal.y)
        if (leather) ao *= 0.85 + 0.15 * exposed
        if (armor) ao *= 0.86 + 0.14 * exposed
        if (bone === B.chest && p.z < 0 && (finish === team || finish === dark)) ao *= 0.83 + 0.17 * Math.abs(normal.z)
        const c = rgb[finish],
            [, rough, metalness] = finishes[finish]
        colors.push(Math.round(c.r * ao * 65535), Math.round(c.g * ao * 65535), Math.round(c.b * ao * 65535))
        // The enamel and heraldry stay fixed. Vary dyed cloth and animal hair only.
        const cloth = finish === 'red' || finish === 'blue'
        const coat = finish === 'bay' || finish === 'fur' || finish === 'mane' || finish === 'ash'
        const finishRough = armor
            ? rough + 0.13 * (0.79 - ao) - 0.09 * exposed
            : leather
              ? rough - 0.15 * exposed
              : rough
        surface.push(Math.round(255 * finishRough), Math.round(255 * metalness), cloth ? 255 : 0, coat ? 255 : 0)
        return i
    }
    // Assign loose vertices by identity so both windings move together.
    function face(points: P[], color: Finish, other = false, free?: (p: P) => boolean, joint = r.hem) {
        const normal = points[1]!.clone().sub(points[0]!).cross(points[2]!.clone().sub(points[0]!)).normalize()
        const ids = points.map((p) => {
            const id = vertex(p, normal, color)
            if (free?.(p)) joints[id] = joint
            return id
        })
        for (let i = 2; i < ids.length; i++) index.push(ids[0]!, ids[i - 1]!, ids[i]!)
        if (other) face([...points].reverse(), color, false, free, joint)
    }
    const flap = pack ? (p: P) => p.y < 82 : undefined
    const cloak = (p: P) => p.y < sy - 20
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
                // Taper and centre offsets both affect the normal of a bent
                // elliptical section. Rods still use the circular shortcut.
                if (y === up) {
                    normal.set(u / a, 0, q / b)
                    normal.y =
                        -(
                            normal.x * (hi[0] - lo[0] + (hi[3] - lo[3]) * u) +
                            normal.z * (hi[2] - lo[2] + (hi[4] - lo[4]) * q)
                        ) / Math.max(0.001, hi[1] - lo[1])
                }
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
    // Closed profile rows duplicate their first point at the seam. Wrap the
    // tangents there so left and right normals agree on a curved surface.
    function patch(rows: P[][], color: Finish, shade?: number[], closed = false) {
        const grid = rows.map((row, j) =>
            row.map((point, i) => {
                const prev = closed && i === 0 ? row.length - 2 : Math.max(0, i - 1)
                const next = closed && i === row.length - 1 ? 1 : Math.min(i + 1, row.length - 1)
                const horizontal = row[next]!.clone().sub(row[prev]!)
                const vertical = rows[Math.min(j + 1, rows.length - 1)]![i]!.clone().sub(rows[Math.max(j - 1, 0)]![i]!)
                return vertex(point, horizontal.cross(vertical), color, shade?.[j])
            }),
        )
        for (let j = 1; j < grid.length; j++) {
            const low = grid[j - 1]!,
                high = grid[j]!
            for (let i = 1; i < high.length; i++)
                index.push(low[i - 1]!, low[i]!, high[i]!, low[i - 1]!, high[i]!, high[i - 1]!)
        }
    }
    function head() {
        bone = B.head
        const headSurface = { patch, face, rod }
        if (human) humanHead(r, level, headSurface)
        else demonHead(r, level, headSurface)
    }
    function humanBody() {
        bone = B.chest
        const y = rise
        const hem = y + (rider ? 79 : 66)
        const shell: Ring[] = [
            [0, tiny ? hem : y + 94, 0, 21 * w, 16],
            [0, sy - 11, lean, (heavy ? 24.5 : 22.5) * w, heavy ? 18.5 : 17],
            [0, sy + 8, lean + 1, 13, 12],
        ]
        if (field) shell.splice(1, 0, [0, y + 104, 2, (heavy ? 18 : 17) * w, 14])
        if (near) shell.splice(2, 0, [0, y + 113, lean - 1, (heavy ? 21 : 19.5) * w, 16.8])
        if (field) shell.splice(shell.length - 1, 0, [0, sy, lean, 22 * w, 15])
        loft(shell, uniform, n, false)
        if (!tiny) {
            loft(
                [
                    [0, hem, -1, 23 * w, 16],
                    [0, y + 96, 0, 19 * w, 15],
                ],
                'navy',
                n,
                false,
            )
            // Draped split skirt. Mounts keep the cloth above the saddle.
            for (const s of sides) {
                const low = v(s * 2, hem - 2 + s, 17),
                    high = v(s * 0.5, y + 94, 15.3)
                for (const j of near ? [1, 2, 3] : [3]) {
                    const t = j / 3
                    const next = v(s * (2 + 17 * t) * w, hem - 2 + 4 * t + s, 17 - 6 * t * t + (j === 1 ? 2 : 0))
                    const upper = v(s * (0.5 + 15 * t) * w, y + 94, 15.3 - 5 * t * t)
                    const panel = [low.clone(), next, upper, high.clone()]
                    face(s < 0 ? panel.reverse() : panel, j === 2 ? 'navy' : 'blue', false, flap)
                    if (near) {
                        if (pack) bone = r.hem
                        strap(low.clone().add(v(0, 1, 0.3)), next.clone().add(v(0, 1, 0.3)), 0.55, 'linen')
                        bone = B.chest
                    }
                    low.copy(next)
                    high.copy(upper)
                }
            }
            ring(y + 92, 0, 21 * w, 16.7, 6, 'boot')
            if (field) {
                if (near) block(v(0, y + 95, 16.6), 3.8, 2.8, 0.85, 'bronze')
                else strap(v(-3.8, y + 95, 17), v(3.8, y + 95, 17), 2.8, 'bronze')
                if (near) {
                    block(v(0, y + 95, 17.4), 2.7, 1.65, 0.4, 'leather')
                    for (const s of sides) {
                        const x = 14 * s * w
                        loft(
                            [
                                [x, y + 83, 12, 4.3, 3.1],
                                [x, y + 85, 12, 6, 4.1],
                                [x, y + 94, 11, 5.6, 3.8],
                            ],
                            'leather',
                            6,
                        )
                        loft(
                            [
                                [x, y + 90, 12, 5.9, 4.6],
                                [x, y + 95, 11, 5.8, 4.1],
                            ],
                            'hide',
                            6,
                            false,
                        )
                        if (fine) rod(v(x, y + 90, 16), v(x, y + 90, 17), 1, 0.8, 'brass', 5, true)
                    }
                }
            }
            // Gorget / folded cowl follows the slope of the shoulders.
            loft(
                [
                    [0, sy - 4, lean, 20 * w, 17.5],
                    [0, sy + 9, lean + 1, 13, 12.8],
                ],
                heavy ? 'iron' : 'blue',
                n,
                false,
            )
            if (field) {
                loft(
                    [
                        [0, sy + 1, lean, 17.7 * w, 16],
                        [0, sy + 4, lean + 1, 16 * w, 14.7],
                    ],
                    heavy ? 'bronze' : 'navy',
                    n,
                    false,
                )
                for (const s of sides) {
                    const edge = v(s * 17 * w, sy - 1, lean + 11)
                    const throat = v(0, sy - 9, lean + 19.8)
                    const seam = v(s * 9 * w, sy - 5, lean + 17.8)
                    const border = heavy ? 'brass' : 'navy'
                    strap(edge, seam, 1.1, border)
                    strap(seam, throat, 1.1, border)
                    if (near) {
                        rod(edge, edge.clone().add(v(0, 0, 2)), 2.35, 2, 'bronze', fine ? 6 : 5, true)
                        for (let i = 0; i < 3; i++) {
                            const yy = y + 98 + i * 4
                            strap(
                                v(s * (18 + i) * w, yy + 3, 10 + i),
                                v(0, yy, 18 + 1.4 * i),
                                heavy ? 1.35 : 0.55,
                                heavy ? 'iron' : 'padded',
                            )
                        }
                    }
                }
                if (!heavy || rider) {
                    const points = [
                        v(-17 * w, sy, lean + 14),
                        v(-6, sy - 11, lean + 20),
                        v(6, sy - 23, lean + 18.7),
                        v(16 * w, y + 97, 11),
                    ]
                    for (let i = 1; i < points.length; i++) strap(points[i - 1]!, points[i]!, 2.5, 'leather')
                    if (near) {
                        strap(v(-8, sy - 9, lean + 20.3), v(-4, sy - 13, lean + 20.4), 3, 'bronze')
                        strap(v(-7, sy - 10, lean + 20.6), v(-5, sy - 12, lean + 20.7), 2.1, 'boot')
                    }
                }
            }
        } else
            face(
                [v(-18 * w, hem, 14), v(18 * w, hem, 14), v(16 * w, y + 96, 16), v(-16 * w, y + 96, 16)],
                'blue',
                false,
                flap,
            )
        if (pack) return
        const end = y + (rider ? 68 : 47)
        const count = [12, 8, 4, 2, 1][level]!
        const at = (i: number, t: number) => {
            const u = (2 * i) / count - 1
            return v(
                u * (26 - 7 * t) * w + 2 * (1 - t),
                end + t * (sy + 4 - end) + (1 - t) * (4 * u * u + 1.5 * u),
                -29 + t * (lean + 16) + u * u * 5 + (i % 2 ? 3 : -1) * (1 - 0.6 * t),
            )
        }
        for (let i = 0; i < count; i++) {
            const strip = (a: number, b: number, c: Finish) =>
                face([at(i, a), at(i + 1, a), at(i + 1, b), at(i, b)], c, true, cloak)
            const band = field ? 0.028 : 0
            if (band) strip(0, band, 'ivory')
            strip(band, 1, i % 4 === 1 ? 'navy' : 'blue')
        }
    }
    function demonBody() {
        bone = B.chest
        const y = rise,
            hem = y + (rider ? 79 : 65)
        const girth = orc ? (heavy ? 32 : 30) : 20
        // A forward-sloping rib cage tapers into a smaller waist. Carry the
        // neck up inside the head skirt to cover the turn of the neck.
        const chest: Ring[] = [
            [0, tiny ? hem : y + 91, 0, 21 * w, 16],
            [0, sy - 8, lean, girth, orc ? 21 : 16],
            [0, sy + 14, lean + 1, orc ? 16 : 12, 14],
        ]
        if (field) chest.splice(1, 0, [0, y + 105, lean * 0.46, 17.8 * w, 14.6])
        if (near) chest.splice(2, 0, [0, sy - 15, lean - 1, girth * 0.89, orc ? 19 : 15])
        if (field) chest.splice(chest.length - 1, 0, [0, sy + 1, lean, girth * 0.9, orc ? 18 : 14])
        loft(chest, uniform, n, false)
        if (!tiny) {
            loft(
                [
                    [0, hem, -2, 24 * w, 18],
                    [0, y + 96, 0, 20 * w, 15],
                ],
                'wine',
                n,
                false,
            )
            ring(y + 91, 0, 21.5 * w, 17, 7, 'boot')
            loft(
                [
                    [0, sy - 3, lean + 2, orc ? 24 : 18, 17.5],
                    [0, sy + 13, lean + 2, orc ? 17 : 13, 14],
                ],
                heavy ? 'mail' : 'wine',
                n,
                false,
            )
            if (field) {
                // Riveted throat guard over the mail, or a wrapped scarf.
                loft(
                    [
                        [0, sy + 2, lean + 2, orc ? 22.6 : 17.2, 17.1],
                        [0, sy + 5, lean + 2, orc ? 21.3 : 16.1, 16.5],
                    ],
                    heavy ? 'rust' : 'red',
                    n,
                    false,
                )
                const bibDepth = lean + (orc ? 22 : 17)
                for (const s of sides) {
                    const corner = v(s * girth * 0.69, sy, lean + (orc ? 13.9 : 11.3))
                    const mid = v(s * girth * 0.38, sy - 6, bibDepth - 1.6)
                    const heart = v(0, sy - 11, bibDepth)
                    const binding = heavy ? 'rust' : 'leather'
                    strap(corner, mid, 1.65, binding)
                    strap(mid, heart, 1.65, binding)
                    if (near) {
                        rod(corner, corner.clone().add(v(0, 0, 2)), 2.8, 2.3, 'bronze', 6, true)
                        const x = s * 16 * w
                        loft(
                            [
                                [x, y + 82, 11, 4.2, 3.6],
                                [x, y + 87, 12, 5.8, 4.6],
                                [x, y + 94, 10, 5.2, 4],
                            ],
                            'leather',
                            6,
                        )
                        strap(v(x - 5, y + 91, 16), v(x + 5, y + 90, 16), 1.85, 'hide')
                        if (fine) rod(v(x, y + 90, 15), v(x, y + 90, 17), 1.2, 1, 'bronze', 5, true)
                        for (let i = 0; i < 3; i++) {
                            const h = y + 99 + i * 4
                            const root = v(0, h, 20 + i * 2.3)
                            const edge = v(s * (18 + i) * w, h + 4, 12 + i * 2)
                            const m = v(s * 10 * w, h + 1, 18 + i * 2.4)
                            strap(root, m, heavy ? 1.7 : 0.6, heavy ? 'mail' : 'hide')
                            strap(m, edge, heavy ? 1.7 : 0.6, heavy ? 'mail' : 'hide')
                        }
                    }
                }
                const a = v(-girth * 0.61, sy + 1, lean + 15),
                    b = v(-girth * 0.23, sy - 7, bibDepth + 0.6),
                    c = v(girth * 0.29, sy - 18, bibDepth - 1),
                    d = v(15 * w, y + 96, 14)
                strap(a, b, 2.9, 'leather')
                strap(b, c, 2.9, 'leather')
                strap(c, d, 2.9, 'leather')
                if (fine && orc) {
                    const plate = (h: number, spread: number, depth: number) => [
                        v(-spread, h + 2, depth - 4),
                        v(0, h, depth),
                        v(spread, h + 2, depth - 4),
                    ]
                    patch(
                        [plate(y + 98, 17, 19), plate(y + 106, 20, 24), plate(y + 111, 21, 27)],
                        heavy ? 'iron' : 'leather',
                        [0.62, 0.86, 1],
                    )
                }
                if (near) {
                    strap(b.clone().add(v(-2, 1.4, 0.6)), b.clone().add(v(2, -1.4, 0.6)), 3.6, 'bronze')
                    strap(b.clone().add(v(-1, 0.7, 1.1)), b.clone().add(v(1, -0.7, 1.1)), 2.4, 'boot')
                }
                strap(v(-4, y + 94, 17.5), v(4, y + 94, 17.5), 2.7, 'bronze')
            }
        }
        // Offset split hem, with overlapping iron tassets on the heavy troops.
        if (tiny)
            face(
                [v(-16 * w, hem, 15), v(16 * w, hem, 15), v(15 * w, y + 93, 16), v(-15 * w, y + 93, 16)],
                'red',
                false,
                flap,
            )
        else
            for (const s of sides) {
                const edge = v(18 * s * w, hem + 4, 11)
                const tip = v(3 * s, hem - 4 + s, 18)
                const waist = v(s * 1.2, y + 92, 16)
                const side = v(14 * s * w, y + 92, 12)
                const panel = [tip, edge, side, waist]
                face(s > 0 ? panel : panel.reverse(), 'red', false, flap)
                if (near) {
                    if (pack) bone = r.hem
                    strap(tip.clone().add(v(0, 1, 0.7)), edge.clone().add(v(0, 1, 0.7)), 0.9, 'rust')
                    bone = B.chest
                    if (heavy)
                        for (let i = 0; i < 3; i++) {
                            const x = (13 + i) * s * w,
                                h = y + 87 - i * 5
                            face(
                                [v(x - 6, h - 5, 16), v(x + 6, h - 4, 16), v(x + 5, h + 1, 15), v(x - 5, h, 15)],
                                i === 1 ? 'mail' : 'iron',
                            )
                        }
                }
            }
        if (pack) return
        const count = [10, 7, 4, 2, 1][level]!
        const hemPoint = (i: number) => {
            const u = (2 * i) / count - 1
            return v(
                u * 27 * w + 3,
                y + (rider ? 68 : 46) + (i % 2 ? 4 : 0) + 5 * u * u,
                -29 + (i % 2 ? 3 : -1) + 4 * u * u,
            )
        }
        const shoulder = (i: number) => v(((2 * i) / count - 1) * 21 * w, sy + 4, lean - 12)
        for (let i = 0; i < count; i++) {
            const a = hemPoint(i),
                b = hemPoint(i + 1)
            face([a, b, shoulder(i + 1), shoulder(i)], i % 3 === 1 ? 'wine' : 'red', true, cloak)
            bone = r.hem
            if (near)
                face(
                    [
                        a,
                        b,
                        a
                            .clone()
                            .lerp(b, 0.42)
                            .add(v(0, -5, 0)),
                    ],
                    'rust',
                    true,
                )
            bone = B.chest
        }
    }
    // Landmarks and joints are shared. Change cross sections in rest space,
    // leaving the ankle, sole and grip positions on the baked skeleton.
    const buildWidth = human ? 1 : orc ? 1.19 : 0.86
    function legs() {
        r.legs.forEach(({ hip, knee, ankle }, i) => {
            bone = B.hip + i * 3
            const thigh = heavy ? metal : 'padded'
            rod(hip, knee.clone().lerp(hip, -0.1), 11.6 * buildWidth, 6.9 * buildWidth, thigh)
            if (near) {
                const { x, y, z } = knee
                const plate: Ring[] = [
                    [x, y - 6, z, 6.4, 7.8],
                    [x, y, z + 2, 8.4, 10.2],
                    [x, y + 6, z + 1, 8.1, 8.7],
                ]
                if (fine) plate.splice(2, 0, [x, y + 3, z + 2, 8.2, 10])
                if (!human) for (const row of plate) row[3] *= buildWidth
                loft(plate, heavy ? metal : 'leather', limb, false)
                rod(
                    hip.clone().lerp(knee, 0.59),
                    hip.clone().lerp(knee, 0.68),
                    9.5 * buildWidth,
                    9.1 * buildWidth,
                    heavy ? 'iron' : 'boot',
                )
                if (fine) {
                    const s = i === 0 ? -1 : 1
                    rod(
                        v(x + s * 7.4 * buildWidth, y, z + 4),
                        v(x + s * 8.6 * buildWidth, y, z + 4),
                        1.3,
                        1.2,
                        'bronze',
                        6,
                        true,
                    )
                }
            }
            bone++
            const boot = heavy ? metal : 'leather'
            const section = (t: number, a: number, d: number, offset = 0): Ring => {
                const p = knee.clone().lerp(ankle, t)
                return [p.x, p.y, p.z + offset, a * buildWidth, d]
            }
            if (field) {
                const calf = [section(1.08, 5.8, 6.5), section(0.32, 7.6, 9.5, -1.9), section(-0.1, 7.1, 7.6)]
                if (near) calf.splice(1, 0, section(0.82, 4.9, 5.7), section(0.57, 6.25, 7.4, -1.7))
                loft(calf, boot, limb, false)
                loft([section(0.27, 8.2, 9.1, -1), section(0.18, 8.3, 9, -0.8)], heavy ? trim : 'boot', limb, false)
                if (near) {
                    loft([section(0.84, 6.2, 7.2), section(0.74, 6.3, 7.4)], 'boot', limb, false)
                    if (fine) loft([section(0.51, 7.9, 8.9, -1.3), section(0.45, 8.2, 9.4, -1.3)], 'boot', limb, false)
                }
            } else
                rod(
                    knee.clone().lerp(ankle, -0.11),
                    ankle.clone().lerp(knee, -0.1),
                    8.1 * buildWidth,
                    5.8 * buildWidth,
                    boot,
                )
            bone++
            const { x, y, z } = ankle
            if (tiny && rider) return
            const foot: Ring[] = [
                [x, y - 9, z + 5.6, 7.5, 16.8],
                [x, y + 4, z, 6.1, 8],
            ]
            if (field) foot.splice(1, 0, [x, y - 4, z + 6, 7.8, 16.5])
            if (near) foot.splice(2, 0, [x, y - 1, z + 3.5, 7, 13])
            if (!human) for (const row of foot) row[3] *= buildWidth
            loft(foot, 'boot', limb, !tiny)
            if (near) {
                loft(
                    [
                        [x, y - 7, z + 11, 7.7 * buildWidth, 12.5],
                        [x, y - 3.3, z + 11, 7.3 * buildWidth, 12],
                        [x, y, z + 7, 6.5 * buildWidth, 9],
                    ],
                    boot,
                    limb,
                    false,
                )
                loft(
                    [
                        [x, y + 1, z, 6.9 * buildWidth, 9.1],
                        [x, y + 3.5, z, 6.8 * buildWidth, 8.4],
                    ],
                    heavy ? 'iron' : 'leather',
                    limb,
                    false,
                )
            }
        })
    }
    function buildArms() {
        r.arms.forEach(({ shoulder, elbow, hand }, i) => {
            const s = i ? 1 : -1
            bone = B.left + i * 3
            rod(
                shoulder.clone().lerp(elbow, tiny ? 0 : 0.15),
                elbow.clone().lerp(shoulder, -0.18),
                (heavy ? 9.2 : 8.3) * buildWidth,
                6.6 * buildWidth,
                heavy ? 'mail' : team,
            )
            if (!tiny) {
                const { x, y, z } = shoulder
                // The shoulder cap is strapped to the tunic. The sleeve
                // can rotate beneath it while reaching for an arrow.
                const sleeve = bone
                if (bow) bone = B.chest
                const width = (heavy ? 12.7 : 10.4) * buildWidth
                const pad: Ring[] = [
                    [x + s * 3, y - 11, z, width, heavy ? 13 : 11.5],
                    [x + s * 1.7, y - 2, z, width, heavy ? 13 : 11],
                    [x - s * 2.8, y + 7, z, 5.8, 6.2],
                ]
                if (near) pad.splice(2, 0, [x - s * 0.6, y + 4, z, width - 2.1, 9.8])
                loft(pad, heavy ? metal : dark, limb)
                if (field)
                    loft(
                        [
                            [x + s * 3, y - 11.5, z, width + 0.6, heavy ? 13.6 : 12],
                            [x + s * 3, y - 9, z, width + 0.4, heavy ? 13.5 : 11.9],
                        ],
                        heavy ? trim : 'leather',
                        limb,
                        false,
                    )
                if (orc && heavy) {
                    const base = v(x + s * 6, y + 2, z)
                    const tip = v(x + s * 17, y + 17, z - 3)
                    if (field) rod(base, tip, 4.4, 0.24, 'horn', limb)
                    else face([v(x, y + 3, z), tip, v(x + s * 12, y, z)], 'horn', true)
                    if (near) rod(base, base.clone().lerp(tip, 0.28), 5, 4, 'rust', limb)
                    if (fine) {
                        // Overlap the lower lame under the shoulder cup.
                        loft(
                            [
                                [x + s * 5, y - 16, z, width - 1, 13],
                                [x + s * 4, y - 11, z, width + 0.2, 13.8],
                            ],
                            'mail',
                            limb,
                            false,
                        )
                        loft(
                            [
                                [x + s * 5, y - 16.3, z, width - 0.6, 13.4],
                                [x + s * 5, y - 15, z, width - 0.5, 13.5],
                            ],
                            'rust',
                            limb,
                            false,
                        )
                    }
                }
                bone = sleeve
                if (near) {
                    rod(
                        shoulder.clone().lerp(elbow, 0.4),
                        shoulder.clone().lerp(elbow, 0.55),
                        9.1 * buildWidth,
                        8.8 * buildWidth,
                        heavy ? 'iron' : 'leather',
                    )
                    const k = elbow
                    loft(
                        [
                            [k.x, k.y - 7, k.z, 5, 5],
                            [k.x + s, k.y, k.z - 0.7, 7.7 * buildWidth, 8],
                            [k.x, k.y + 6, k.z, 6.6, 7],
                        ],
                        heavy ? 'iron' : dark,
                        limb,
                        false,
                    )
                    if (fine)
                        rod(
                            v(x + s * (width + 0.2), y - 5, z),
                            v(x + s * (width + 2.55), y - 5, z),
                            1.35,
                            1.1,
                            'brass',
                            6,
                            true,
                        )
                }
            }
            bone++
            const at = (t: number) => elbow.clone().lerp(hand, t)
            const cuff = heavy ? 'iron' : 'leather'
            if (field) {
                rod(at(-0.11), at(0.37), 6.7 * buildWidth, 7.6 * buildWidth, human ? (heavy ? 'mail' : team) : skin)
                rod(at(0.25), at(0.95), 7.95 * buildWidth, 4.15 * buildWidth, cuff)
                rod(at(0.74), at(0.84), 5.8 * buildWidth, 5.3 * buildWidth, heavy ? trim : 'boot')
                if (near) rod(at(0.26), at(0.34), 8.2 * buildWidth, 7.85 * buildWidth, heavy ? metal : 'boot')
            } else rod(at(-0.12), at(1.07), 7.8 * buildWidth, 5.4 * buildWidth, cuff)
            bone++
            if (tiny) return
            const { x, y, z } = hand
            const alongShaft = i === 1 && (pike || r.type === 'cavalry')
            const palm: Ring[] = [
                [x, y - 5.5, z - 0.7, 3.9, 4.4],
                [x, y - 1, z - 0.8, 5.65, 5.6],
                [x, y + 5.2, z - 0.5, 4.8, 4.8],
            ]
            if (!near) {
                palm[0] = [x, y - 5.5, z, 5.3, 5.6]
                palm.splice(1, 1)
            }
            if (!human) for (const row of palm) row[3] *= buildWidth
            loft(palm, human ? 'boot' : skin, limb)
            if (near) {
                const finger = human ? (heavy ? 'iron' : 'leather') : skin
                // Rotate the closing fist into the plane of its grip. On a
                // lance the index finger leads along the inclined shaft.
                const slope = alongShaft
                    ? lanceSlope(rider)
                    : i && (r.type === 'infantry' || r.type === 'engineer')
                      ? 0.28
                      : 0
                const local = (a: number, h: number, d: number) =>
                    alongShaft
                        ? v(x + s * a * buildWidth, y + d + slope * h, z + h - slope * d)
                        : v(x + s * a * buildWidth, y + h - slope * d, z + d + slope * h)
                // Continuous partial rings: the palm closes the inner side.
                // Stagger the proximal knuckles and taper towards the pinky.
                // Leave a gap for the nock between index and middle finger.
                // Hook the fingertips back around the string on the drawing hand.
                const drawing = bow && i === 1
                for (let j = 0; j < 4; j++) {
                    const h = drawing ? [-4.35, -2.25, -0.25, 3.5][j]! : j * 2.28 - 3.45
                    const size = [0.83, 0.96, 1, 0.94][j]!
                    const curl = j === 0 ? 0.82 : 1
                    const joint = (a: number, d: number, offset: number, dx: number, dz: number, radius: number) =>
                        (fine ? [-1.68, -0.55, 0.55, 1.68] : [-1.6, 0, 1.6]).map((angle) => {
                            const depth = radius * size * Math.cos(angle)
                            return local(
                                a + dx * depth,
                                h + offset + radius * size * Math.sin(angle),
                                (d + dz * depth) * curl,
                            )
                        })
                    const rows = [
                        joint(4.1, 0.8, 0.38, 1, 0, 1.52),
                        joint(3.75, 4.4, 0.14, 0.67, 0.78, 1.41),
                        joint(-0.45, 5.45, -0.12, -0.2, 1, 1.31),
                        drawing && j > 0
                            ? joint(-2.4, 0.45, -0.18, -0.92, -0.35, 1.06)
                            : joint(-3.6 * curl, 3.1, -0.31, -0.85, 0.4, 1.1),
                    ]
                    if (s > 0 === alongShaft) for (const row of rows) row.reverse()
                    patch(rows, finger, [0.68, 1, 0.91, 0.66])
                }
                rod(local(-3, 3.5, -1), local(-4.65, 2.3, 3.5), 2.3, 1.85, finger, fine ? 5 : 4)
                rod(local(-4.65, 2.6, 3), local(-2.55, drawing ? -1.6 : alongShaft ? 1.1 : 0.15, drawing ? 2.4 : 5.45), 1.9, 1.38, finger, fine ? 5 : 4, true)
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
                if (near)
                    for (let i = 0; i < 6; i++) {
                        const y = 79 + i * 11
                        rod(board(s * 24, y, 0.6), board(s * 24, y, 2), 1.15, 0.86, 'brass', 5, true)
                    }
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
            if (near && i % 2 === 0) rod(pt(i, 33, 0), pt(i, 33, 2.2), 1.5, 1.15, 'bronze', 5, true)
        }
        if (!tiny) oval(v(center.x, 108, 57), 11, 11, 8, 'iron')
        for (const s of sides) face([pt(0, 16 * s, 7), pt(0, 23 * s, 7), v(center.x, 82, 58)], 'horn', true)
    }
    function shaft(hand: P) {
        const pitch = lanceSlope(rider)
        const at = (t: number, x = 0, y = 0) => hand.clone().add(v(x, pitch * t + y, t))
        const len = lanceLength(rider)
        rod(at(-81), at(len), 2.35, 1.65, 'oak', tiny ? 3 : limb)
        const tip = at(len + 30)
        if (!tiny) rod(at(len - 7), at(len + 6), 3.2, 2.2, 'iron')
        for (const s of sides) {
            const edge = at(len + 10, s * 5, 0)
            face([at(len), edge, tip], s < 0 ? 'light' : 'steel', true)
            if (near) face([at(len, 0, 2), edge, tip], s < 0 ? 'steel' : 'light', true)
        }
        if (!tiny) {
            const loose = at(len - 54, 0, -23)
            face([at(len - 11), at(len - 28), loose], team, true, (p) => p === loose, r.pennant)
        }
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
            // At icon size taper the tips to pay for the string and shaft.
            if (tiny) face([at(s * 38, -9), at(s * 38, -3), end], 'yew', true)
            else rod(mid, end, 1.8, 1.05, 'yew')
            if (field) {
                rod(at(s * 32, -5), mid, 2.5, 2.2, 'bronze')
                rod(at(s * 64, -20), end, 1.8, 1.3, 'horn')
            }
            bone = B.string + (s > 0 ? 1 : 0)
            if (tiny) face([end, r.arms[1]!.hand, r.arms[1]!.hand.clone().add(v(0, 0, 1.5))], 'linen', true)
            else rod(end, r.arms[1]!.hand, 0.37, 0.37, 'linen', 3)
        }
        bone = B.arrow
        const tail = r.arms[1]!.hand
        if (tiny) face([tail, tail.clone().add(v(0, 1.8, 0)), tail.clone().add(v(0, 0, 87))], 'ivory', true)
        else {
            const end = tail.clone().add(v(0, 0, field ? 80 : 87))
            rod(r.arms[1]!.hand, end, 0.71, 0.66, 'ivory', 3)
            if (field) rod(end, end.clone().add(v(0, 0, 7)), 2.1, 0.1, 'light', 4)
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
            !tiny,
        )
        rod(v(-32, 144, -20), v(32, 144, -20), 11, 11, team, tiny ? 3 : n, !tiny)
        if (!tiny) {
            for (const s of sides) {
                rod(v(s * 13, 77, -44), v(s * 13, 138, -39), 2.2, 2.2, 'boot', 4)
                rod(v(s * 14, 136, lean - 15), v(s * 14, sy + 5, lean + 10), 3, 3, 'hide', field ? 4 : 3)
                rod(v(s * 14, sy + 5, lean + 10), v(s * 18, 105, lean + 17), 2.7, 2.7, 'hide', field ? 4 : 3)
                if (field) {
                    rod(v(s * 15, 144, -20), v(s * 19, 144, -20), 11.8, 11.8, 'boot', n)
                    block(v(s * 13, 109, -44), 3, 3, 2, 'brass')
                    if (s > 0) block(v(s * 25, 97, -27), 6, 11, 10, 'leather')
                }
            }
            if (near) {
                block(v(0, 121, -39), 20, 10, 3, 'leather')
                for (const s of sides) rod(v(s * 32, 144, -20), v(s * 33, 144, -20), 6, 6, dark, n, true)
            }
        }
        bone = B.parcel
        const bag = satchel()
        if (field) block(bag, 7, 10, 8, 'leather')
        else if (!tiny) rod(bag.clone().add(v(0, -10, 0)), bag.clone().add(v(0, 10, 0)), 10, 8, 'leather', 3, true)
        else {
            // Four faces from the hidden pack caps keep the parcel at LOD 4.
            const top = bag.clone().add(v(0, 12, 0))
            const a = bag.clone().add(v(-12, -9, -6)),
                b = bag.clone().add(v(12, -9, -6)),
                c = bag.clone().add(v(0, -9, 12))
            for (const tri of [
                [a, b, c],
                [a, top, b],
                [b, top, c],
                [c, top, a],
            ])
                face(tri, 'leather')
        }
        bone = B.right + 2
        const hand = r.arms[1]!.hand
        rod(staffTip(hand), v(hand.x, 138, hand.z - 4), 1.85, 2.2, 'oak')
        if (field) rod(v(hand.x, 135, hand.z - 4), v(hand.x, 141, hand.z - 4), 3, 2.2, 'bronze')
    }
    function arms() {
        buildArms()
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
    // Bind each end of the leather strip to its own joint. The two sides
    // have opposing normals and move with the same baked transforms.
    function link(a: P, b: P, start: number, end: number, width: number) {
        const previous = bone
        const normal = b.clone().sub(a).cross(up).normalize()
        const offset = up.clone().multiplyScalar(width)
        for (const side of sides) {
            const n = normal.clone().multiplyScalar(side)
            bone = start
            const low = vertex(a.clone().sub(offset), n, 'boot')
            const high = vertex(a.clone().add(offset), n, 'boot')
            bone = end
            const left = vertex(b.clone().sub(offset), n, 'boot')
            const right = vertex(b.clone().add(offset), n, 'boot')
            if (side > 0) index.push(low, left, right, low, right, high)
            else index.push(low, right, left, low, high, right)
        }
        bone = previous
    }
    function bind(id: number) {
        bone = id
    }
    for (level of levels) {
        const start = index.length
        fine = level === 0
        near = level <= 1
        field = level <= 2
        tiny = level === 4
        n = [12, 8, 6, 4, 4][level]!
        limb = [8, 6, 4, 3, 3][level]!
        if (rider) mountMesh(r, level, { bind, link, loft, face, rod, patch })
        if (human) humanBody()
        else demonBody()
        head()
        arms()
        legs()
        ranges.push({ start, count: index.length - start })
    }
    const geometry = new T.BufferGeometry()
    geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
    if (textured) geometry.setAttribute('uv', new T.Uint16BufferAttribute(texcoords, 2, true))
    geometry.setAttribute(
        'normal',
        new T.Int16BufferAttribute(
            normals.map((a) => Math.round(a * 32767)),
            3,
            true,
        ),
    )
    geometry.setAttribute('color', new T.Uint16BufferAttribute(colors, 3, true))
    geometry.setAttribute('guardSurface', new T.Uint8BufferAttribute(surface, 4, true))
    // Rigid vertices have no second joint or weight. WebGL supplies zero
    // for the missing y/z components of the shared vec3 depth shader input.
    geometry.setAttribute('guardJoints', new T.Uint8BufferAttribute(joints, 1))
    geometry.setIndex(index)
    geometry.name = r.name
    return { geometry, ranges }
}
