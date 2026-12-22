// Retopology in the rest space of guard-motion.glb, cm, +Z forward.
// Retain separate joints at the cuffs and knees. Never collapse the shield,
// sword, helmet or mantle into the torso, even at the last level.
import { Vector3 } from 'three'

const xyz = (x, y, z) => new Vector3(x, y, z)
const tile = 'plate ridge iron gold mail strap boot glove blue hem enamel ivory black wood lining cloth'.split(' ')

export function guardLods(bones) {
    const positions = [],
        normals = [],
        uv = [],
        joints = [],
        ao = [],
        indices = [],
        ranges = []
    function vertex(p, n, material, joint, shade = 1) {
        const id = positions.length / 3
        positions.push(p.x / 100, p.y / 100, p.z / 100)
        normals.push(...n.clone().normalize().toArray())
        const t = tile.indexOf(material)
        if (t < 0 || !bones.includes(joint)) throw Error(material + ' ' + joint)
        uv.push(((t % 4) + 0.5) / 4, (Math.floor(t / 4) + 0.5) / 4)
        joints.push(bones.indexOf(joint), 0, 0)
        const value = Math.round(255 * shade)
        ao.push(value, value, value)
        return id
    }
    function triangle(a, b, c) {
        const p = new Vector3().fromArray(positions, 3 * a)
        const u = new Vector3().fromArray(positions, 3 * b).sub(p)
        const v = new Vector3().fromArray(positions, 3 * c).sub(p)
        const n = new Vector3().fromArray(normals, 3 * a)
        if (u.cross(v).dot(n) < 0) indices.push(a, c, b)
        else indices.push(a, b, c)
    }
    function face(points, normal, color, bone, shade) {
        const ids = points.map((p) => vertex(p, normal, color, bone, shade))
        for (let i = 2; i < ids.length; i++) triangle(ids[0], ids[i - 1], ids[i])
    }
    const up = xyz(0, 1, 0),
        front = xyz(0, 0, 1),
        back = xyz(0, 0, -1)
    // The normals follow the tapered cross section even on the triangular limbs.
    function tube(bone, rows, colors, count, caps = '', shade = 0.88) {
        const rings = rows.map(([x, y, z, w, d], j) => {
            const low = rows[Math.max(0, j - 1)],
                high = rows[Math.min(rows.length - 1, j + 1)]
            const height = Math.max(1, high[1] - low[1])
            return Array.from({ length: count }, (_, i) => {
                const angle = ((i + (count === 3 ? 0 : 0.5)) * Math.PI * 2) / count
                const a = Math.sin(angle),
                    b = Math.cos(angle)
                // Surface normal perpendicular to both the elliptical ring and
                // the longitudinal tangent, including the shift of its centre.
                const dx = high[0] - low[0] + (high[3] - low[3]) * a
                const dz = high[2] - low[2] + (high[4] - low[4]) * b
                const nx = a / w,
                    nz = b / d
                return { p: xyz(x + w * a, y, z + d * b), n: xyz(nx, -(nx * dx + nz * dz) / height, nz) }
            })
        })
        const band = (ring, color) => ring.map(({ p, n }) => vertex(p, n, color, bone, shade))
        let prev
        for (let j = 1; j < rings.length; j++) {
            const c = colors[j - 1]
            const lo = c === colors[j - 2] ? prev : band(rings[j - 1], c)
            const hi = band(rings[j], c)
            for (let i = 0; i < count; i++) {
                const k = (i + 1) % count
                triangle(lo[i], lo[k], hi[k])
                triangle(lo[i], hi[k], hi[i])
            }
            prev = hi
        }
        if (caps.includes('b'))
            face(
                rings[0].map((v) => v.p),
                xyz(0, -1, 0),
                colors[0],
                bone,
                shade,
            )
        if (caps.includes('t'))
            face(
                rings.at(-1).map((v) => v.p),
                up,
                colors.at(-1),
                bone,
                shade,
            )
    }
    function rod(bone, a, b, r1, r2, color, n = 4) {
        const dir = b.clone().sub(a).normalize()
        const u = dir
                .clone()
                .cross(Math.abs(dir.z) < 0.9 ? front : up)
                .normalize(),
            v = dir.clone().cross(u)
        const ring = (p, r) =>
            Array.from({ length: n }, (_, i) => {
                const t = (i * 2 * Math.PI) / n
                const normal = u.clone().multiplyScalar(Math.cos(t)).addScaledVector(v, Math.sin(t))
                return vertex(p.clone().addScaledVector(normal, r), normal, color, bone, 0.9)
            })
        const low = ring(a, r1),
            high = ring(b, r2)
        for (let i = 0; i < n; i++) {
            const k = (i + 1) % n
            triangle(low[i], low[k], high[k])
            triangle(low[i], high[k], high[i])
        }
    }

    // Same heater shield profile, convexity and device as Blender's shield().
    function shield(level) {
        const hand = 'HandL',
            close = level === 2,
            tiny = level === 4
        const point = (x, y, offset = 0) => xyz(x - 24.7, y, 52.3 - 0.012 * x * x + 0.22 * x + 0.08 * (y - 108) + offset)
        const steps = close ? 6 : tiny ? 2 : 4
        const border = close ? 2.2 : 1.9
        function field(inset, color, z, reverse = false) {
            const strips = []
            for (let i = 0; i <= steps; i++) {
                const t = (2 * i) / steps - 1,
                    x = t * (27 - inset)
                const n = xyz(0.024 * x - 0.22, -0.08, 1).normalize()
                if (reverse) n.negate()
                const row = [65 + 31 * Math.abs(t) ** 1.65 + inset * 1.3, 145 - 4 * t * t - inset]
                strips.push(row.map((y) => vertex(point(x, y, z), n, color, hand, 0.84)))
                if (i) {
                    const [a, b] = strips[i - 1],
                        [c, d] = strips[i]
                    triangle(a, c, d)
                    triangle(a, d, b)
                }
            }
            return strips
        }
        const outer = field(0, 'enamel', 1.3)
        const rear = field(0, 'gold', -1.9, true)
        if (!tiny) {
            const get = (i) => new Vector3().fromArray(positions, i * 3).multiplyScalar(100)
            const edge = (i, j, k, l, n) => face([i, j, k, l].map(get), n, 'gold', hand)
            for (let i = 0; i < steps; i++)
                for (const end of [0, 1]) {
                    edge(outer[i][end], outer[i + 1][end], rear[i + 1][end], rear[i][end], xyz(0, end ? 1 : -1, 0))
                    const a = get(outer[i][end]),
                        b = get(outer[i + 1][end])
                    const dh = end ? -border : border
                    face(
                        [a, b, b.clone().add(xyz(0, dh, 0.15)), a.clone().add(xyz(0, dh, 0.15))].map((p) =>
                            p.addScaledVector(front, 0.15),
                        ),
                        front,
                        'gold',
                        hand,
                    )
                }
            for (const i of [0, steps]) {
                const sign = i === 0 ? -1 : 1
                edge(...outer[i], rear[i][1], rear[i][0], xyz(sign, 0, 0))
                const a = get(outer[i][0]),
                    b = get(outer[i][1])
                face(
                    [a, b, b.clone().add(xyz(-sign * border, 0, 1.9)), a.clone().add(xyz(-sign * border, 0, 1.9))].map((p) =>
                        p.addScaledVector(front, 0.15),
                    ),
                    front,
                    'gold',
                    hand,
                )
            }
        }
        const mark = (points, c) =>
            face(
                points.map(([x, y]) => point(x, y, tiny ? 5 : 3.5)),
                front,
                c,
                hand,
            )
        for (const side of [-1, 1]) {
            if (tiny)
                mark(
                    [
                        [side * 3, 117],
                        [side * 20, 126],
                        [side * 4, 98],
                    ],
                    'ivory',
                )
            else
                for (let i = 0; i < 3; i++) {
                    const a = 3 + i,
                        b = 21 - 4 * i,
                        h = 116 - 8 * i
                    mark(
                        [
                            [side * a, h],
                            [side * b, h + 11],
                            [side * (b - 2), h + 3],
                            [side * a, h - 6],
                        ],
                        'ivory',
                    )
                }
        }
        mark(
            [
                [-2.4, 120],
                [2.4, 120],
                [0, 86],
            ],
            'gold',
        )
        if (!tiny) {
            mark(
                [
                    [-8, 116],
                    [-8, 119],
                    [0, 122],
                    [8, 119],
                    [8, 116],
                ],
                'gold',
            )
            mark(
                [
                    [-3, 128],
                    [0, 133],
                    [3, 128],
                    [0, 120],
                ],
                'gold',
            )
        }
    }

    for (const level of [2, 3, 4]) {
        const start = indices.length,
            close = level === 2,
            tiny = level === 4
        const n = close ? 8 : tiny ? 4 : 5,
            limb = close ? 5 : 3
        const h = 'Helm',
            chest = 'Chest'
        // Coincident silhouette landmarks are deliberately shared by all three meshes.
        tube(
            h,
            tiny
                ? [
                      [-3, 143, 11, 12, 15],
                      [-3, 155, 11, 15, 17],
                      [-3, 159, 11, 15, 17],
                      [-3, 175, 9, 8, 9],
                  ]
                : [
                      [-3, 143, 11, 10, 13],
                      [-3, 155, 11.5, 12.4, 16.5],
                      [-3, 159, 10, 12.6, 16],
                      [-3, 167, 9, 11.8, 14],
                      [-3, 172, 9, 8.2, 10],
                      [-3, 174.9, 9, 3, 4],
                  ],
            tiny ? ['plate', 'black', 'plate'] : ['plate', 'black', 'plate', 'plate', 'plate'],
            tiny ? 3 : n,
            't',
            0.89,
        )
        if (close) {
            tube(
                h,
                [
                    [-3, 158.5, 10, 13, 15.6],
                    [-3, 160, 10, 13, 15.8],
                ],
                ['gold'],
                n,
            )
            for (const side of [-1, 1])
                for (const x of [2, 4.5, 7]) {
                    const u = x * side - 3
                    const z = 27.1 - 0.041 * x * x
                    face(
                        [xyz(u - 0.5, 149, z), xyz(u + 0.5, 149, z), xyz(u + 0.5, 153, z + 0.7), xyz(u - 0.5, 153, z + 0.7)],
                        front,
                        'black',
                        h,
                    )
                }
        }
        tube(
            chest,
            tiny
                ? [
                      [0, 88, 0, 22, 18],
                      [-3, 127, 4, 31, 23],
                      [-3, 146, 8, 13, 14],
                  ]
                : [
                      [0, 88, 0, 17, 13],
                      [-2, 112, 2, 22, 17],
                      [-3, 129, 6, 24, 18],
                      [-3, 142, 8, 12, 12],
                      [-3, 149, 8, 10, 11],
                  ],
            tiny ? ['plate', 'iron'] : ['plate', 'plate', 'plate', 'iron'],
            n,
            tiny ? '' : 't',
        )
        tube(
            'Pelvis',
            tiny
                ? [
                      [0, 67, -2, 27, 20],
                      [0, 96, -1, 21, 16],
                  ]
                : [
                      [0, 67, -2, 22, 16],
                      [0, 84, -2, 22, 16],
                      [0, 91, -2, 21, 16],
                      [0, 98, -1, 18, 14],
                  ],
            tiny ? ['iron'] : ['iron', 'strap', 'plate'],
            tiny ? 3 : n,
            tiny ? '' : 'b',
        )
        if (close) {
            tube(
                chest,
                [
                    [-3, 129, 9, 20, 18],
                    [-3, 132, 9, 20, 18],
                    [-3, 141, 9, 13, 13],
                ],
                ['gold', 'iron'],
                8,
            )
            for (const s of [-1, 1])
                for (let i = 0; i < 3; i++) {
                    const y = 70 + i * 6,
                        z = 19.5 - i * 1.6
                    face(
                        [xyz(s * 3, y, z), xyz(s * 19, y - 1, z - 6), xyz(s * 21, y + 6, z - 7), xyz(s * 3, y + 7, z - 2)],
                        front,
                        i === 1 ? 'iron' : 'plate',
                        'Pelvis',
                    )
                }
        }
        // Cloth stays on its original bones so it follows the same drape in Fall.
        const cape = tiny
            ? [
                  [51, 27, -29, 'Hem'],
                  [135, 23, -10, 'Chest'],
              ]
            : [
                  [51, 27, -29, 'Hem'],
                  [90, 23, -22, 'Fold'],
                  [116, 22, -16, 'Mantle'],
                  [137, 22, -9, 'Chest'],
              ]
        const folds = close ? 5 : tiny ? 1 : 2
        for (const sign of [-1, 1]) {
            const rows = cape.map(([y, w, z, b]) =>
                Array.from({ length: folds + 1 }, (_, i) => {
                    const x = w * ((2 * i) / folds - 1)
                    return vertex(
                        xyz(x - 2, y + 0.11 * x, z + sign * 3 + 1.8 * Math.cos(i * Math.PI)),
                        xyz(close ? 0.46 * Math.sin(1.4 * i) : 0, -0.2 * sign, sign),
                        'blue',
                        b,
                        0.9,
                    )
                }),
            )
            for (let j = 1; j < rows.length; j++)
                for (let i = 0; i < folds; i++) {
                    const a = rows[j - 1],
                        b = rows[j]
                    triangle(a[i], a[i + 1], b[i])
                    triangle(a[i + 1], b[i + 1], b[i])
                }
        }
        for (const s of [-1, 1]) {
            const side = s < 0 ? 'L' : 'R',
                z = s < 0 ? 17 : -22
            const hip = xyz(s * 11, 82, 0),
                knee = xyz(s * 16, 46, s < 0 ? 22 : -8),
                ankle = xyz(s * 16, 10, z)
            rod('Thigh' + side, hip, knee.clone().lerp(hip, -0.115), 10, 7.5, 'plate', limb)
            rod('Shin' + side, knee.clone().lerp(ankle, -0.1), ankle.clone().lerp(knee, -0.1), 7.9, 5.2, 'plate', limb)
            tube(
                'Boot' + side,
                [
                    [s * 18, 0, z + 6, 7.7, 16.5],
                    [s * 16, 12, z + 1, 6.4, 9.5],
                ],
                ['iron'],
                close ? 6 : tiny ? 3 : 4,
                tiny ? '' : 't',
            )
            if (close) {
                tube(
                    'Shin' + side,
                    [
                        [s * 16, 40, knee.z, 6, 7],
                        [s * 16, 45, knee.z + 1, 8.4, 9.5],
                        [s * 16, 46.5, knee.z + 1, 8.4, 9.5],
                        [s * 16, 51, knee.z, 7, 8],
                    ],
                    ['iron', 'ridge', 'plate'],
                    5,
                )
                for (const [y, w] of [
                    [18, 6.45],
                    [36, 8.2],
                ]) {
                    const d = ankle.clone().lerp(knee, (y - 10) / 36).z
                    tube(
                        'Shin' + side,
                        [
                            [s * 16, y - 1, d, w, w],
                            [s * 16, y + 1, d, w, w],
                        ],
                        ['boot'],
                        5,
                    )
                }
                tube(
                    'Boot' + side,
                    [
                        [s * 18, 2, z + 6, 7, 15],
                        [s * 17, 6, z + 6, 6.6, 13],
                    ],
                    ['plate'],
                    limb,
                    tiny ? '' : 't',
                )
            }
            const shoulder = xyz(s * 22 - 2.6, 131, 3.5 - 7 * s),
                elbow = xyz(s * 31 - 1.1, 104, 5.5 - 7 * s)
            const grip = s < 0 ? xyz(-23.7, 113, 40.3) : xyz(34.24, 116, 24.38)
            rod('Arm' + side, shoulder, elbow.clone().lerp(shoulder, -0.12), 12, 8, 'iron', limb)
            rod(
                'Forearm' + side,
                elbow.clone().lerp(grip, -0.12),
                grip.clone().lerp(elbow, s < 0 ? -0.24 : -0.07),
                7.6,
                5.6,
                'plate',
                limb,
            )
            if (s < 0 && !tiny) rod('HandL', grip, grip.clone().add(xyz(0, 0, 12)), 3.7, 3.4, 'boot')
            if (!tiny) {
                const x = shoulder.x + 3 * s
                tube(
                    'Arm' + side,
                    [
                        [x, 123, shoulder.z, 12, 13],
                        [x, 132, shoulder.z, 14, 15],
                        [x, 141, shoulder.z, 6, 8],
                    ],
                    ['iron', 'plate'],
                    limb,
                    tiny ? '' : 't',
                )
                if (close)
                    tube(
                        'Hand' + side,
                        [
                            [grip.x, grip.y - 5, grip.z, 5, 6],
                            [grip.x, grip.y + 5, grip.z, 5, 6],
                        ],
                        ['glove'],
                        4,
                        'bt',
                    )
            }
            if (s > 0) {
                const axis = xyz(0.19, 0.81, 0.55).normalize(),
                    across = xyz(0.81, -0.19, 0).normalize()
                const at = (d, w = 0) => grip.clone().addScaledVector(axis, d).addScaledVector(across, w)
                if (!tiny) {
                    rod('HandR', at(-13), at(10), 2.2, 2, 'strap')
                    rod('HandR', at(9, -11), at(9, 11), 1.6, 1.6, 'gold')
                }
                if (tiny) {
                    // Diamond blade, two planes meeting at the same sharp point.
                    const normal = axis.clone().cross(across).normalize()
                    for (const direction of [across, normal]) {
                        const p = grip.clone().addScaledVector(direction, 3.5),
                            q = grip.clone().addScaledVector(direction, -3.5)
                        const n = axis.clone().cross(direction)
                        face([p, q, at(81)], n, 'ridge', 'HandR')
                        face([p, q, at(81)], n.negate(), 'ridge', 'HandR')
                    }
                } else rod('HandR', at(8), at(81), 3.4, 1, 'ridge', 4)
            }
        }
        if (!tiny) rod('Scabbard', xyz(-20, 93, -1), xyz(-35, 36, -36), 3.4, 1.8, 'strap')
        shield(level)
        ranges.push({ start, count: indices.length - start })
    }
    return { ranges, positions, normals, uv, joints, ao, indices }
}
