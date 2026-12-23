import { point as v, sides, type TroopRig } from './troopRig'
import type { MeshSurface } from './troopMesh'

// Local coordinates follow the skull, including the lean of the neck.
// Keep the points of the ears, horns and lower canines through the last range.
export function demonHead(r: TroopRig, level: number, { patch, face, rod }: MeshSurface) {
    const { orc, goblin, rise, lean } = r
    const hood = goblin || r.type === 'scout'
    const skin = orc ? 'olive' : 'moss'
    const crown = hood ? 'wine' : 'iron'
    const near = level <= 1,
        field = level <= 2
    const p = (x: number, y: number, z: number) => v(x * (orc ? 0.98 : 0.96), rise + y, lean + 5 + z)
    const temple = orc ? 15 : 12
    const jaw = orc ? 12 : 7.3
    const lip = orc ? 21 : 17
    const earX = orc ? 23 : 32,
        earY = orc ? 160 : 169
    const hornX = r.type === 'engineer' ? 21 : 24
    const tuskX = orc ? 9 : 5.8,
        tuskY = orc ? 153 : 149
    const ear = (s: number) => p(earX * s, earY, -5)
    const horn = (s: number) => p(hornX * s, 178, 2)
    const canine = (s: number) => p(tuskX * s, tuskY, lip + 2)
    if (level === 4) {
        // Fold the brow and jaw out of the front of a closed skull.
        const pair = (x: number, y: number, z: number) => [p(-x, y, z), p(x, y, z)] as const
        const [a, b] = pair(temple, 162, 11),
            [c, d] = pair(temple, 162, -13)
        const [e, f] = pair(jaw, 140, lip - 2),
            [g, h] = pair(temple, 140, -12)
        const [l, m] = pair(7, 175, -3)
        face([a, b, m, l], crown)
        face([d, c, l, m], crown)
        face([c, a, l], crown)
        face([b, d, m], crown)
        face([g, e, a, c], crown)
        face([f, h, d, b], crown)
        face([h, g, c, d], crown)
        face([e, f, b, a], skin)
    } else {
        // Cut the helmet away around the exposed face. The skirt overlaps
        // the neck even when the head turns independently of the chest.
        const n = [16, 12, 8, 5][level]!
        const arc = (y: number, w: number, d: number, z: number, gap = 0, drop = 0) =>
            Array.from({ length: n + 1 }, (_, i) => {
                const t = gap + ((Math.PI - gap) * 2 * i) / n
                return p(w * Math.sin(t), y - drop * Math.cos(t), z + d * Math.cos(t))
            })
        const brim = arc(163, temple + 1, 18, -1, 0, 2)
        const cap = arc(175, field ? 5 : 8, field ? 6 : 9, -4)
        const dome = [brim, cap]
        if (field) dome.splice(1, 0, arc(170, temple - 1, 15, -3))
        if (near) dome.splice(2, 0, arc(173, temple - 5, 10, -4))
        patch(dome, crown)
        face(cap.slice(0, -1), crown)
        const skirt = [arc(136, temple + 2, 15, -3, 0.84, -3), arc(163, temple + 1, 18, -1, 0.84, 2)]
        if (near) skirt.splice(1, 0, arc(154, temple + 1, 17, -2, 0.83))
        patch(skirt, crown, [0.58, 0.9, 1])
        if (field) {
            patch(
                [arc(161.5, temple + 1.9, 19.6, -1, 0, 2), arc(164.3, temple + 1.9, 19.6, -1, 0, 2)],
                hood ? 'red' : 'rust',
            )
            if (level === 0 && !hood) {
                for (const s of sides)
                    for (const x of [4, 10]) {
                        const z = 18.9 - 0.036 * x * x
                        rod(p(s * x, 161.2, z - 1.7), p(s * x, 161.2, z), 0.9, 0.7, 'bronze', 5, true)
                    }
            }
        }
        // Width and depth vary independently at the muzzle, zygoma and brow.
        const row = (y: number, w: number, depth: number, cheek: number) => {
            const half = [p(0, y, depth)]
            if (near) half.push(p(w * 0.28, y, depth - 0.45))
            half.push(p(w * 0.62, y, cheek))
            if (near) half.push(p(w * 0.89, y, cheek - 3.4))
            half.push(p(w, y, 4))
            return [
                ...half
                    .slice(1)
                    .reverse()
                    .map((q) => q.clone().setX(-q.x)),
                ...half,
            ]
        }
        const chin = row(139, jaw * 0.79, lip - 3, lip - 4.5)
        const lower = row(145, jaw, lip, lip - 1.1)
        const top = row(162, temple - 2, 13.5, 10.8)
        const cheeks = row(152, temple - 0.5, 17, 15.1)
        const mouth = row(147, jaw, lip - 1.3, lip - 2.2)
        const socket = row(155, temple - 0.4, 15, 13.4)
        const brow = row(158, temple - 0.7, 16.9, 14.5)
        if (near) {
            patch(
                [
                    chin,
                    row(142, jaw * 0.94, lip - 0.3, lip - 2.4),
                    lower,
                    mouth,
                    row(149, jaw * 0.92, lip - 1.4, lip - 3.6),
                    cheeks,
                    socket,
                    brow,
                    top,
                ],
                skin,
                [0.5, 0.8, 1, 0.44, 0.82, 1, 0.39, 1, 0.53],
            )
        } else if (field) patch([chin, lower, cheeks, socket, brow, top], skin, [0.63, 1, 0.91, 0.45, 1, 0.62])
        else {
            patch([chin, lower, top], skin, [0.6, 1, 0.8])
            for (const s of sides) face([p(2 * s, 155, 18.9), p(s * 6, 153, 17.6), p(s * 10, 157, 15.2)], 'boot', true)
        }

        if (field) {
            const width = orc ? 4.8 : 2.8
            // Broad nostrils on the orc, a narrow hooked bridge on the goblin.
            const ridge = (y: number, w: number, tip: number, edge: number) => [
                p(-w, y, edge),
                p(0, y, tip),
                p(w, y, edge),
            ]
            patch(
                [
                    ridge(orc ? 149.5 : 148.7, width - 0.6, orc ? 21.3 : 21.9, lip - 2),
                    ridge(151.5, width, orc ? 22 : 23.4, 17.6),
                    ridge(155, 2.6, 19.2, 14.5),
                    ridge(159, 2.1, 17.4, 15),
                ],
                skin,
                [0.52, 1, 0.93, 0.78],
            )
            for (const s of sides) {
                const eye = (x: number, y: number, offset = 0) => p(s * x, y, 17.3 - 0.26 * x + offset)
                const front = (points: ReturnType<typeof p>[]) => (s > 0 ? points : points.reverse())
                face(
                    front([
                        eye(2.5, 155.1),
                        eye(4.6, 154.2),
                        eye(7.2, 154.5),
                        eye(9.2, 156.1),
                        eye(6.7, 156.5),
                        eye(4.1, 156.1),
                    ]),
                    'boot',
                )
                face(
                    front([
                        eye(3.9, 155.2, 0.24),
                        eye(5.1, 154.78, 0.28),
                        eye(6.5, 154.9, 0.28),
                        eye(7.8, 155.8, 0.23),
                        eye(5.9, 155.93, 0.23),
                    ]),
                    'eye',
                )
                if (near) {
                    face(
                        front([
                            eye(5.1, 154.6, 0.55),
                            eye(6.35, 154.8, 0.55),
                            eye(6.5, 156.2, 0.53),
                            eye(5.1, 156.2, 0.53),
                        ]),
                        'shadow',
                    )
                    if (!orc)
                        face(front([p(s * 0.6, 149.35, 21.9), p(s * 2.4, 150, 19.5), p(s * 1.7, 150.63, 21.1)]), 'boot')
                    if (orc)
                        face(front([p(s * 1, 150.2, 21.8), p(s * 3.5, 150.2, 19.7), p(s * 2.6, 151.1, 20.7)]), 'boot')
                    const fold = (x: number, y: number, z: number) => [
                        p(s * x, y, z),
                        p(s * x, y + 1.3, z + 0.9),
                        p(s * x, y + 3.8, z - 2),
                    ]
                    const folds = [fold(0.75, 155.6, 17.5), fold(5.5, 156.1, 16.9), fold(10.5, 157.4, 13.2)]
                    patch(s > 0 ? folds : folds.reverse(), skin, [0.49, 1, 0.91])
                    if (level === 0) {
                        face(
                            front([eye(5.28, 155.44, 0.63), eye(5.71, 155.39, 0.63), eye(5.42, 155.88, 0.63)]),
                            'ivory',
                        )
                        // Recess the corners of the mouth and pick up the lower lid.
                        face(
                            front([
                                eye(3.3, 154.8, 0.22),
                                eye(5.4, 153.9, 0.25),
                                eye(8.9, 155.3, 0.12),
                                eye(5.2, 154.4, 0.14),
                            ]),
                            skin,
                        )
                        if (orc && s < 0) {
                            face(front([p(-9.6, 150, 15.3), p(-9.2, 150, 15.6), p(-7.7, 153, 15.5)]), 'padded')
                            face(front([p(-7.5, 157, 16.5), p(-7, 157, 17.3), p(-6.6, 159, 17)]), 'padded')
                        }
                    }
                    face(
                        front([
                            p(0, 146.1, lip + 0.2),
                            p(s * jaw * 0.66, 145, lip - 0.5),
                            p(s * jaw * 0.81, 146, lip - 1.8),
                            p(0, 147.2, lip - 0.1),
                        ]),
                        'boot',
                    )
                    if (hood) {
                        const wrap = (h: number, w: number, z: number) => [
                            p(s * w, h, z),
                            p(s * (w + 2), h, z + 1),
                            p(s * (w + 5), h, z - 4),
                        ]
                        const rows = [
                            wrap(137, jaw - 1, 11),
                            wrap(151, temple - 2, 11),
                            wrap(160, temple - 3, 12),
                            wrap(162, 6, 15),
                        ]
                        patch(s > 0 ? rows : rows.map((a) => a.reverse()), 'red')
                    }
                }
            }
        }
    }

    // Sweep one continuous tip rather than intersecting two cones.
    function taper(rows: [ReturnType<typeof p>, number][], count: number) {
        patch(
            rows.map(([center, radius], i) => {
                const tangent = rows[Math.min(i + 1, rows.length - 1)]![0].clone()
                    .sub(rows[Math.max(0, i - 1)]![0])
                    .normalize()
                const x = tangent
                    .clone()
                    .cross(v(0, 0, 1))
                    .normalize()
                const z = x.clone().cross(tangent)
                return Array.from({ length: count + 1 }, (_, j) => {
                    const a = (2 * Math.PI * j) / count
                    return center
                        .clone()
                        .addScaledVector(x, radius * Math.sin(a))
                        .addScaledVector(z, radius * Math.cos(a))
                })
            }),
            'horn',
            [0.58, 0.91, 1, 1],
        )
    }
    for (const s of sides) {
        if (hood || field) {
            const bottom = p(s * (temple - 2), 148, 7),
                upper = p(s * (temple - 2), 157, 6)
            const tip = ear(s)
            if (near) {
                const rim = p(s * (temple + 3), goblin ? 161 : 157, 5.4)
                const lobe = p(s * (temple + 3), 151, 5.3)
                const well = p(s * (temple + 3), 155, 3.6)
                const outline = [bottom, lobe, tip, rim, upper]
                if (s < 0) outline.reverse()
                for (let i = 0; i < outline.length; i++) {
                    face([outline[i]!, outline[(i + 1) % outline.length]!, well], i === 2 ? skin : 'olive')
                }
                face([...outline].reverse(), skin)
                rod(upper, rim, 1.3, 1, skin, 5)
                rod(rim, tip, 1.05, 0.14, skin, 5)
            } else face([bottom, tip, upper], skin, true)
        }
        if (!hood) {
            const base = p(s * 12, 161, 0),
                bend = p(s * (hornX - 2), 168, -4)
            if (field) {
                const count = level === 0 ? 8 : near ? 6 : 4
                if (level === 0)
                    taper(
                        [
                            [base, 5.1],
                            [p(s * (hornX - 4), 165, -3), 4.1],
                            [p(s * (hornX - 1), 171, -3), 2.6],
                            [horn(s), 0.13],
                        ],
                        count,
                    )
                else
                    taper(
                        [
                            [base, 5.2],
                            [bend, 3.3],
                            [horn(s), 0.14],
                        ],
                        count,
                    )
                if (near) rod(base, base.clone().lerp(bend, 0.47), 5.8, 5, 'bronze', count)
            } else face([p(11 * s, 155, 2), horn(s), p(15 * s, 166, -2)], 'horn', true)
        }
        const x = tuskX * s,
            d = orc ? 2.45 : 1.35
        if (near) {
            const base = p(x * 0.85, 143, lip - 1.5),
                bend = p(x * 1.1, orc ? 148 : 146, lip + 1.5)
            if (level === 0)
                taper(
                    [
                        [base, d],
                        [p(x, 145, lip + 0.5), d * 0.94],
                        [bend, d * 0.64],
                        [canine(s), 0.12],
                    ],
                    7,
                )
            else
                taper(
                    [
                        [base, d],
                        [bend, d * 0.69],
                        [canine(s), 0.11],
                    ],
                    5,
                )
        } else if (field) rod(p(x, 143, lip - 1), canine(s), d, 0.16, 'horn', 4)
        else face([p(x - d, 143, lip + 0.3), p(x + d, 143, lip + 0.3), canine(s)], 'horn', true)
    }
}
