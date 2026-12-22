import { B, point as v, sides, type TroopRig } from './troopRig'
import type { MeshSurface, Finish, Ring } from './troopMesh'

type P = ReturnType<typeof v>
type MountSurface = MeshSurface & {
    bind: (bone: number) => void
    link: (a: P, b: P, start: number, end: number, width: number) => void
    loft: (rows: Ring[], color: Finish, count: number, caps?: boolean) => void
}

// Rest-space sections in centimetres, +Z forward. Only the meshes vary
// with distance. Hooves, bit, saddle and rein grips stay on the same rig.
export function mountMesh(r: TroopRig, level: number, { bind, link, loft, face, rod, patch }: MountSurface) {
    const { wolf } = r
    const fine = level === 0,
        near = level <= 1,
        field = level <= 2,
        tiny = level === 4
    const coat = wolf ? 'fur' : 'bay',
        hair = wolf ? 'ash' : 'mane'
    const team = wolf ? 'red' : 'blue',
        edge = wolf ? 'rust' : 'bronze'
    const ribs = [14, 10, 7, 5, 4][level]!,
        limb = [8, 6, 4, 3, 3][level]!
    // Each transverse section has a separate back and belly. The same
    // construction is used on the angled face axis, from poll to nose.
    type Profile = [number, number, number, number, number] // along, centre, half-width, above, below
    function hull(
        rows: Profile[],
        at: (x: number, t: number, h: number) => P,
        count: number,
        finish: Finish,
        capStart: boolean,
        capEnd: boolean,
    ) {
        const cross = rows.map(([t, y, width, top, bottom]) =>
            Array.from({ length: count + 1 }, (_, i) => {
                const a = (2 * Math.PI * (i + (count === 4 ? 0.5 : 0))) / count
                const u = Math.sin(a),
                    c = -Math.cos(a)
                const k = count === 4 ? 1.31 : 1
                return at(k * u * width, t, y + k * c * (c < 0 ? bottom : top))
            }),
        )
        patch(cross, finish, undefined, true)
        if (capStart) face(cross[0]!.slice(0, -1).reverse(), finish)
        if (capEnd) face(cross[cross.length - 1]!.slice(0, -1), finish)
    }
    const along = (x: number, z: number, y: number) => v(x, y, z)
    bind(B.mount)
    const body: Profile[] = [
        [-84, 115, wolf ? 14 : 18, 16, 19],
        [-55, 114, wolf ? 31 : 36, 35, 35],
        [44, 114, wolf ? 34 : 37, 39, 43],
        [79, 119, 17, 23, 26],
    ]
    if (!tiny) body.splice(2, 0, [-12, 113, wolf ? 26 : 33, 32, wolf ? 20 : 33])
    if (field) body.splice(3, 0, [19, 112, wolf ? 30 : 35, 37, 39])
    if (near) body.splice(1, 0, [-73, 116, wolf ? 24 : 31, 28, 28])
    if (fine) body.splice(body.length - 1, 0, [65, 116, 30, 32, 39])
    hull(body, along, ribs, coat, true, true)
    // The horse's neck rises from the withers. The wolf carries its head
    // forward, with a tapering rib cage and a deeper ruff under the jaw.
    const neck: Ring[] = wolf
        ? [
              [0, 105, 58, 26, 26],
              [0, 137, 70, 30, 36],
              [0, 163, 89, 18, 26],
          ]
        : [
              [0, 107, 57, 26, 26],
              [0, 146, 58, 25, 32],
              [0, 185, 79, 14, 17],
          ]
    if (near) neck.splice(2, 0, wolf ? [0, 155, 80, 24, 32] : [0, 167, 65, 18, 27])
    if (tiny) {
        neck.shift()
        neck[0] = wolf ? [0, 122, 61, 31, 37] : [0, 124, 54, 34, 32]
    } else if (near) neck.splice(1, 0, wolf ? [0, 121, 65, 30, 31] : [0, 126, 57, 29, 31])
    loft(neck, coat, tiny ? 4 : ribs, false)
    if (!tiny) {
        if (wolf) {
            for (const s of sides) {
                const layers = near ? 5 : field ? 3 : 1
                for (let i = 0; i < layers; i++) {
                    const z = 89 - i * 8,
                        y = 158 - i * 4
                    const root = v(s * (19 + i * 2), y, z)
                    const tip = v(s * (32 + i), y - 21, z - 22)
                    const ridge = v(s * (30 + i), y - 6, z - 5)
                    face([root, tip, ridge], i % 2 ? 'fur' : 'ash', true)
                    face([root, v(s * (23 + i), y - 18, z + 3), tip], i % 2 ? 'ash' : 'fur', true)
                    if (near) face([ridge, tip, v(s * (25 + i), y + 1, z - 14)], 'fur', true)
                }
            }
        } else {
            const mane: Ring[] = [
                [0, 145, 33, 7, 12],
                [-2, 169, 45, 7, 13],
                [0, 192, 72, 5, 12],
            ]
            if (near) mane.splice(2, 0, [-2, 184, 57, 6, 12])
            loft(mane, 'mane', limb, false)
            if (field)
                for (let i = 0; i < (near ? 7 : 4); i++) {
                    const t = i / (near ? 7 : 4)
                    const y = 151 + 43 * t,
                        z = 31 + 42 * t * t
                    face([v(-3, y, z), v(-10, y - 13, z - 11), v(1, y + 4, z + 9)], 'mane', true)
                }
        }
    }
    // The pad wraps the barrel but stops at the belly. Keep the coloured
    // side panels visible on both flanks, including the shadow LOD.
    for (const s of sides) {
        const flank = (x: number, y: number, z: number) => v(s * x, y, z)
        const cloth = (z: number) => [flank(35, 94, z), flank(38, 115, z), flank(33, 137, z), flank(17, 150, z)]
        if (tiny) {
            const cloth = [flank(37, 94, -41), flank(37, 94, 14), flank(37, 144, 14), flank(37, 144, -41)]
            face(s > 0 ? cloth.reverse() : cloth, team)
        } else {
            const rows = [cloth(-43), cloth(18)]
            if (field) rows.splice(1, 0, cloth(-12))
            patch(s > 0 ? rows : rows.reverse(), team)
            if (field) {
                rod(flank(35.5, 95, -43), flank(35.5, 95, 18), 1.5, 1.5, edge, 4)
                if (near) {
                    rod(flank(36, 99, -43), flank(36, 99, 18), 0.85, 0.85, wolf ? 'wine' : 'ivory', 4)
                    rod(flank(33, 140, -8), flank(39, 115, -8), 3, 3, 'boot', 5)
                    rod(flank(39, 115, -8), flank(34, 91, -8), 3, 3, 'boot', 5)
                    rod(flank(34, 91, -8), flank(15, wolf ? 96 : 82, -8), 3, 3, 'boot', 5)
                    rod(flank(39, 109, -8), flank(42, 109, -8), 3, 2.6, edge, 6, true)
                }
                // A saddle bag with a flap, buckle and keeper.
                loft(
                    [
                        [s * 32, 108, -46, 8, 13],
                        [s * 34, 116, -46, 9, 15],
                        [s * 33, 134, -46, 9, 13],
                    ],
                    'leather',
                    limb,
                )
                if (near) {
                    loft(
                        [
                            [s * 34, 123, -46, 10, 15],
                            [s * 33, 136, -46, 10, 14],
                        ],
                        'hide',
                        limb,
                        false,
                    )
                    rod(flank(43, 113, -46), flank(44, 133, -46), 1.9, 1.9, 'boot', 4)
                    rod(flank(43, 122, -46), flank(46, 122, -46), 2.1, 1.8, edge, 5, true)
                }
                // Stirrup tread is at the sole, nine cm below the ankle.
                const ankle = r.legs[s < 0 ? 0 : 1]!.ankle
                const foot = ankle.clone().add(v(0, -10, 11))
                const buckle = flank(48, 97, 15)
                rod(flank(34, 144, 12), buckle, 2.3, 1.8, 'leather', 4)
                const outside = foot.clone().add(v(s * 9, 0, 0)),
                    inside = foot.clone().add(v(-s * 9, 0, 0))
                rod(outside, inside, 1.7, 1.7, 'iron', 4)
                rod(outside, buckle, 1.3, 1.3, 'iron', 4)
                if (near) rod(inside, buckle, 1.3, 1.3, 'iron', 4)
                const clasp = flank(30, 122, 72)
                rod(flank(33, 138, 53), clasp, 3.1, 3.1, team, 4)
                rod(clasp, flank(17, 107, 79), 3.1, 3.1, team, 4)
                if (near) rod(clasp, clasp.clone().add(v(s * 2, 0, 2)), 3.5, 3.1, edge, 6, true)
                rod(flank(17, 107, 79), v(0, 104, 84), 3.1, 3.1, team, 4)
            }
        }
    }
    if (!tiny) {
        hull(
            [
                [-34, 144, 22, 14, 8],
                [-5, 145, 26, 6, 10],
                [23, 145, 22, 13, 9],
            ],
            along,
            limb,
            'leather',
            true,
            true,
        )
        if (near) {
            rod(v(-19, 155, -31), v(19, 155, -31), 4, 4, 'boot', limb, true)
            rod(v(-16, 154, 22), v(16, 154, 22), 3.2, 3.2, 'hide', limb, true)
        }
    }

    bind(B.muzzle)
    const down = wolf ? 0.36 : 0.66,
        forward = Math.sqrt(1 - down * down)
    const at = (x: number, t: number, h: number) =>
        v(x, (wolf ? 153 : 181) - down * t + forward * h, (wolf ? 98 : 88) + forward * t + down * h)
    const skull: Profile[] = wolf
        ? [
              [-18, 0, 16, 18, 18],
              [6, 0, 22, 21, 21],
              [28, -3, 13, 11, 12],
              [45, -3, 9.8, 8, 8],
          ]
        : [
              [-17, 0, 11, 14, 14],
              [3, 0, 18.5, 19, 23],
              [31, -1, 12, 12, 14],
              [54, -1, 12, 10, 10],
          ]
    if (near) skull.splice(2, 0, wolf ? [18, 0, 18, 17, 17] : [16, 0, 16, 17, 20])
    if (fine) skull.splice(skull.length - 1, 0, wolf ? [35, -3, 11.7, 10.5, 11] : [38, -1, 12.8, 11.6, 13])
    if (tiny) {
        skull.splice(2, 1)
        for (const row of skull) row[3] *= 2
    } else skull[skull.length - 1] = wolf ? [40, -3, 11, 10, 10] : [44, -1, 13.5, 12, 12]
    hull(skull, at, tiny ? 3 : ribs, coat, !tiny, false)
    if (tiny)
        hull([skull[2]!, wolf ? [50, 0, 7, 11, 7] : [59, -2, 10, 17, 9]], at, 3, wolf ? 'charcoal' : 'mane', false, true)
    else {
        // Share the seam with the bridge of the nose, avoiding stacked surfaces.
        const nose: Profile[] = wolf
            ? [skull[skull.length - 1]!, [46, -2, 9.6, 9, 8], [50, 0, 6, 5, 5]]
            : [skull[skull.length - 1]!, [53, -1, 13, 11.8, 11.4], [59, -2, 9.5, 8, 8]]
        if (!field) nose.splice(1, 1)
        if (near) nose.splice(2, 0, wolf ? [49, -1, 8, 8, 7] : [57, -1, 11.5, 10, 10])
        hull(nose, at, ribs, wolf ? 'charcoal' : 'mane', false, true)
        if (field) {
            hull(
                wolf
                    ? [
                          [30, -3, 13.7, 12, 13],
                          [33, -3, 13, 11.5, 12.5],
                      ]
                    : [
                          [35, -1, 14, 13, 15],
                          [39, -1, 14, 13, 14],
                      ],
                at,
                ribs,
                'boot',
                false,
                false,
            )
            // A pale blaze or a lighter lower jaw follows the face axis.
            if (!wolf) {
                const mark = (t: number, h: number, w: number) => [at(-w, t, h), at(0, t, h + 0.45), at(w, t, h)]
                patch(
                    [
                        mark(-3, 18.3, 2.4),
                        mark(3, 19.45, 3.3),
                        mark(16, 17.65, 2.2),
                        mark(31, 11.75, 1.2),
                        mark(34, 11.42, 1.4),
                    ].reverse(),
                    'linen',
                )
            } else
                hull(
                    [
                        [19, -9, 13, 4, 9],
                        [32, -10, 12, 5, 7],
                        [44, -8, 8.4, 4, 6],
                    ],
                    at,
                    limb,
                    'ash',
                    false,
                    true,
                )
        }
    }
    if (!field && !wolf) face([at(-3, 3, 20), at(3, 3, 20), at(0, 33, 15)], 'linen', true)
    for (const s of sides) {
        const q = (x: number, t: number, h: number) => at(x * s, t, h)
        const ear = wolf ? v(s * 20, 192, 87) : v(s * 12, 214, 80)
        const outer = wolf ? v(s * 21, 160, 94) : v(s * 16, 190, 83)
        const inner = wolf ? v(s * 5, 168, 105) : v(s * 5, 193, 91)
        face([outer, ear, inner], hair, true)
        if (!tiny) {
            const back = wolf ? v(s * 10, 164, 79) : v(s * 10, 190, 73)
            face([outer, back, ear], coat, true)
            face([back, inner, ear], coat, true)
            if (field) {
                const inset = v(s * 0.12, 0, 0.65)
                face(
                    [
                        outer.clone().lerp(inner, 0.17).add(inset),
                        ear.clone().lerp(inner, 0.21).add(inset),
                        inner.clone().lerp(outer, 0.17).add(inset),
                    ],
                    'boot',
                    true,
                )
            }
            const bit = q(wolf ? 12 : 13, wolf ? 34 : 39, -4)
            const x = wolf ? 18 : 15
            // Eyes sit under the orbital ridge, against the outer cheek.
            const eye = (t: number, h: number, lift = 0) => q(x + lift - (t - 11) * 0.21 - (h - 9) * 0.55, t, h)
            face([eye(6, 9), eye(11, 6.5), eye(16, 8.5), eye(12, 11.8)], 'shadow', true)
            if (field) {
                face(
                    [eye(8.2, 9, 0.55), eye(11, 7.4, 0.55), eye(14.3, 8.6, 0.55), eye(11, 10.6, 0.55)],
                    wolf ? 'eye' : 'oak',
                    true,
                )
                rod(eye(5, 12, 1), eye(15, 10.8, 0.7), 1.85, 0.8, coat, 5)
                if (fine) rod(eye(6, 8, 0.32), eye(11, 6.6, 0.51), 1.15, 0.74, wolf ? 'ash' : 'boot', 5)
                if (near) {
                    face([eye(10, 8, 1), eye(11.6, 7.6, 1), eye(12.4, 9.3, 1), eye(10.2, 10.4, 1)], 'shadow', true)
                    rod(eye(10, 9.6, 1.2), eye(10, 9.6, 1.65), 0.55, 0.48, 'ivory', 4, true)
                }
                if (wolf) {
                    const tip = q(23, 1, -24)
                    face([q(19, 2, 10), tip, q(19, 19, -4)], 'ash', true)
                    face([q(19, 2, 10), q(27, -9, -13), tip], 'fur', true)
                    face([q(13, 25, -5), q(12, 32, -9), q(9, 45, -6)], 'shadow', true)
                    rod(q(10, 39, -5), q(10, 40, -14), 2.4, 0.16, 'horn', limb)
                } else {
                    face([q(12, 43, -6), q(11, 54, -7), q(7, 59, -6)], 'shadow', true)
                    if (near) {
                        face([q(9.8, 51, 8), q(12, 51, 4), q(12.5, 55, 2), q(10.6, 57, 5), q(9.6, 55, 7.4)], 'shadow', true)
                        rod(q(10, 51, 8), q(11.9, 50, 5), 0.95, 0.75, 'boot', 5)
                    }
                }
                const cheek = q(wolf ? 22 : 19, 3, 2)
                rod(cheek, bit, 1.65, 1.55, 'leather', 4)
                const loop = q(wolf ? 20 : 18, -3, 11)
                rod(cheek, loop.clone().lerp(cheek, -0.1), 1.6, 1.6, 'boot', 4)
                rod(loop.clone().lerp(q(11, -7, 17), -0.12), q(11, -7, wolf ? 19 : 17), 1.65, 1.8, 'leather', 4)
                rod(q(11, -7, wolf ? 19 : 17), q(0, -7, wolf ? 21 : 19), 1.8, 1.8, 'leather', 4)
                if (near) {
                    rod(cheek, q(wolf ? 24 : 21, 3, 2), 2.4, 2, edge, 6, true)
                    rod(q(wolf ? 22 : 19, 3, 2), q(wolf ? 17 : 13, 4, -17), 1.3, 1.1, 'boot', 5)
                }
                if (near) rod(bit, bit.clone().add(v(s * 2, 0, 0)), 2.8, 2.5, edge, 7, true)
            }
            const left = s < 0 || r.type === 'cavalry'
            const grip = r.arms[left ? 0 : 1]!.hand
            const guide = v((wolf ? 35 : 29) * s, wolf ? 155 : 162, 69)
            const hand = left ? B.left + 2 : B.right + 2
            link(grip, guide, hand, B.mount, 1.15)
            link(guide, bit, B.mount, B.muzzle, 1.15)
        }
    }
    bind(B.tail)
    const tail: Ring[] = wolf
        ? [
              [3, 65, -161, 2, 3],
              [0, 89, -131, 14, 19],
              [0, 126, -68, 10, 12],
          ]
        : [
              [3, 38, -110, 4, 5],
              [0, 81, -100, 10, 12],
              [0, 130, -74, 8, 10],
          ]
    if (field) tail.splice(2, 0, wolf ? [0, 108, -99, 16, 22] : [0, 110, -94, 9, 10])
    loft(tail, hair, limb, false)
    if (near)
        for (const s of sides) {
            if (wolf) face([v(s * 12, 95, -120), v(s * 10, 77, -154), v(s * 16, 103, -106)], 'fur', true)
            else rod(v(s * 5, 92, -103), v(s * 7, 42, -114), 4, 1, 'mane', 5)
            if (fine && !wolf)
                for (let n = 0; n < 3; n++)
                    rod(v(s * (4 + n), 88, -102 + n * 3), v(s * (4 + 4 * n), 38 + n * 3, -115 + n * 3), 2.6, 0.4, 'mane', 4)
        }

    // Thigh and shin overlap at the hock. The foot keeps its own transform
    // so the sole stays horizontal while the fetlock flexes above it.
    r.limbs.forEach(({ hip, joint, foot }, i) => {
        const hind = i >= 2,
            side = i % 2 ? 1 : -1
        const base = B.limb + i * 3
        bind(base)
        const upper = (t: number, z: number, w: number, d: number): Ring => {
            const q = joint.clone().lerp(hip, t)
            return [q.x + side * t, q.y, q.z + z, w, d]
        }
        const thigh = [upper(-0.08, 0, 6.7, 7.4), upper(1.32, 0, 8, 12)]
        if (!tiny) thigh.splice(1, 0, upper(0.5, hind ? (wolf ? 23 : 18) : wolf ? -6 : 3, hind ? 15 : 11, hind ? 18 : 13))
        if (field) {
            thigh.splice(1, 0, upper(0.1, 0, 8.5, 10))
            thigh.splice(3, 0, upper(0.96, 0, wolf ? 15 : 18, hind ? 22 : 20))
        } else thigh[thigh.length - 1] = upper(1.19, 0, wolf ? 13 : 15, 18)
        if (near) thigh.splice(2, 0, upper(0.31, hind ? 9 : -2, hind ? 11 : 9, hind ? 12 : 11))
        if (near) thigh.splice(thigh.length - 1, 0, upper(1.18, 0, wolf ? 13 : 15, 17))
        if (fine) thigh.splice(4, 0, upper(0.73, hind ? 9 : -1, hind ? 19 : 15, hind ? 23 : 17))
        loft(thigh, coat, limb, false)
        bind(base + 1)
        const lower = (t: number, z: number, w: number, d: number): Ring => {
            const q = foot.clone().lerp(joint, t)
            return [q.x, q.y, q.z + z, w, d]
        }
        const shin = [lower(-0.06, 0, 6, 7), lower(1.06, 0, 6.5, 7.2)]
        if (field)
            shin.splice(1, 0, lower(0.2, wolf ? -6 : -4, 6.5, 7.5), lower(0.57, -2, wolf ? 5.5 : 4.6, wolf ? 6.5 : 5.4))
        if (near) shin.splice(3, 0, lower(0.95, 0, 7.9, 8.5))
        loft(shin, coat, limb, false)
        if (field) loft([lower(0.12, -3, 7, 8), lower(0.24, wolf ? -6 : -4, 7.1, 8.1)], hair, limb, false)
        bind(base + 2)
        const { x, z } = foot
        const paw: Ring[] = [
            [x, 0, z + 4, wolf ? 11 : 9, wolf ? 15 : 11],
            [x, 13, z, 7, 8],
        ]
        if (field) paw.splice(1, 0, [x, wolf ? 6 : 3, z + 4, wolf ? 11 : 9, wolf ? 14 : 11])
        loft(paw, wolf ? 'ash' : 'charcoal', limb, !tiny)
        if (near) {
            if (wolf)
                for (const digit of [-1, 0, 1]) {
                    const u = x + digit * 5.6,
                        tip = z + 15 - Math.abs(digit) * 2
                    loft(
                        [
                            [u, 0.6, tip, 3.6, 5.1],
                            [u, 4, tip, 4, 6],
                            [u, 8, tip - 3, 2.8, 4],
                        ],
                        'ash',
                        5,
                    )
                    if (fine) rod(v(u, 4, tip + 4), v(u, 1, tip + 8), 1.6, 0.14, 'charcoal', 4)
                }
            else
                loft(
                    [
                        [x, 8, z + 1, 8.3, 10.1],
                        [x, 12, z + 0.3, 7.6, 8.8],
                    ],
                    'mane',
                    limb,
                    false,
                )
        }
    })
}
