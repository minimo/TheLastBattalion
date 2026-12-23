import { point as v, sides, type TroopRig } from './troopRig'
import type { MeshSurface } from './troopMesh'

// Coordinates are relative to the moving head. The open coif, face and
// visor share their landmarks at every resolution, including shadow casters.
export function humanHead(r: TroopRig, level: number, { patch, face, rod }: MeshSurface) {
    const heavy = r.pike || r.type === 'cavalry'
    const hood = !heavy && r.type !== 'engineer'
    const cloth = hood ? 'navy' : 'steel'
    const near = level < 2,
        field = level < 3,
        tiny = level === 4
    const p = (x: number, y: number, z: number) => v(x * (heavy ? 0.95 : 0.9), y + r.rise, z + r.lean + 4)
    // A short ridge keeps the skull rounded even at < 15 pixels. Give
    // its front two colour bands, so a mask never becomes a bare face.
    if (tiny) {
        const row = (y: number, z: number) => [p(-10, y, z), p(10, y, z)] as const
        const front = heavy || r.bow ? 16 : 14
        const [a, b] = row(162, front),
            [c, d] = row(162, -12)
        const [e, f] = row(142, front),
            [g, h] = row(142, -12)
        const [j, k] = row(heavy ? 156 : r.bow ? 152 : 148, front)
        const l = p(-6, 175, -1),
            m = p(6, 175, -1)
        face([a, b, m, l], cloth)
        face([d, c, l, m], cloth)
        face([c, a, l], cloth)
        face([b, d, m], cloth)
        face([g, e, a, c], cloth)
        face([f, h, d, b], cloth)
        face([h, g, c, d], cloth)
        face([e, f, k, j], heavy ? 'iron' : r.bow ? 'navy' : 'mane')
        face([j, k, b, a], heavy ? 'shadow' : 'skin')
        return
    }
    const columns = [15, 11, 8, 6][level]!

    // A cutaway below the brow leaves the cheeks visible in profile.
    const arc = (y: number, width: number, depth: number, center: number, gap = 0, dip = 0, count = columns) =>
        Array.from({ length: count + 1 }, (_, i) => {
            const angle = gap + ((Math.PI - gap) * 2 * i) / count
            return p(width * Math.sin(angle), y - dip * Math.cos(angle), center + depth * Math.cos(angle))
        })
    const brim = hood ? 162 : 161
    const brow = arc(brim, 12.2, 15, 0, 0, 1.5)
    const crown = [brow]
    if (field) crown.push(arc(169, 10.6, 12, -1.7))
    if (near) crown.push(arc(173, 6.7, 8, -2.3))
    const cap = arc(175, field ? 2.2 : 7, field ? 3 : 8, -2)
    crown.push(cap)
    patch(crown, cloth, undefined, true)
    face(cap.slice(0, -1), cloth)
    const back = [arc(142, 12.7, 14, -1, 0.72, -2.5)]
    if (field) back.push(arc(151, 12.5, 15, -1, 0.72))
    back.push(arc(brim, 12.2, 15, 0, 0.72, 1.5))
    patch(back, cloth, [0.63, 0.87, 1])
    patch(
        [arc(brim - 1.6, 12.55, 15.7, 0, 0, 1.5), arc(brim + 0.65, 12.55, 15.7, 0, 0, 1.5)],
        hood ? 'blue' : 'bronze',
        [0.64, 1],
        true,
    )
    // Three planes across the visor give a central keel and swept cheeks.
    function panel(y: number, half: number, tip: number, edge: number, drop = 0) {
        return [p(-half, y, edge), p(0, y - drop, tip), p(half, y, edge)]
    }
    if (heavy) {
        patch([panel(143, 10, 14, 7, 1), panel(155, 11.6, 18, 7, 1.5)], 'iron')
        patch([panel(156, 11.7, 18.7, 7, 1.5), panel(159, 11.7, 16.5, 7, 2)], 'shadow')
        patch([panel(155, 11.6, 18, 7, 1.5), panel(156, 11.7, 18.7, 7, 1.5)], 'steel')
        patch([panel(159, 11.7, 16.5, 7, 2), panel(161, 11.8, 16.7, 7, 2)], 'bronze')
        if (field) {
            for (const s of sides) {
                for (let i = 0; i < (near ? 4 : 2); i++) {
                    const x = 1.75 + i * 1.48
                    const vent = (a: number, y: number) => p(s * a, y + 0.13 * a, 14.7 + (y - 143) * 0.37 - a * 0.88)
                    face([vent(x, 146), vent(x + 0.72, 146), vent(x + 0.89, 150), vent(x + 0.13, 150)], 'shadow', true)
                }
                if (near) {
                    face([p(8 * s, 144, 9.8), p(11.8 * s, 153, 7.5), p(10.2 * s, 159, 10.6)], 'iron', true)
                    rod(p(11 * s, 157, 5), p(12.8 * s, 157, 5), 2, 1.65, 'bronze', level === 0 ? 8 : 5, true)
                    face([p(0, 142, 14.4), p(0.58 * s, 152.5, 17.8), p(0, 154.5, 18.8)], 'steel', true)
                }
            }
        }
        if (r.rider) {
            if (field) rod(p(0, 173, -3), p(0, 174, -14), 3.3, 3.8, 'navy', 6)
            for (const s of sides)
                face([p(0, 176, -4), p(4 * s, 171, -17), p(0, 164, -30), p(0, 174, -18)], 'blue', true)
        }
        return
    }
    // Width, centre depth, cheek depth, temple depth. Eye sockets recede
    // below the brow. A separate lower lip sits inside the beard line.
    const row = (y: number, w: number, z: number, cheek: number, temple: number) => {
        const right = [p(0, y, z)]
        if (near) right.push(p(w * 0.22, y, z - 0.25))
        right.push(p(w * 0.54, y, cheek))
        if (near) right.push(p(w * 0.82, y, temple))
        right.push(p(w, y, 5.6))
        return [
            ...right
                .slice(1)
                .reverse()
                .map((q) => q.clone().setX(-q.x)),
            ...right,
        ]
    }
    const jaw = row(148, r.pack ? 8.1 : 7.3, 14.4, 13.1, 10.5)
    const cheeks = row(153, 9, 14.7, 14.2, 12.1)
    const faceRows = [jaw, cheeks]
    if (near) faceRows.splice(1, 0, row(150, 8.3, 15, 13.3, 10.5))
    if (field) faceRows.push(row(155, 9, 14, 12.9, 10.8), row(156.9, 9.2, 15.1, 14.2, 11.9))
    faceRows.push(row(161, 8.9, 12.6, 11, 9))
    patch(faceRows, 'skin', near ? [0.66, 0.84, 1, 0.51, 0.91, 0.44] : undefined)
    if (!r.bow) {
        const chin = row(r.pack ? 140 : r.rider ? 143 : 142, r.pack ? 4.4 : 5.5, 12.5, 11.3, 8)
        const beard = [chin, row(145, 7.7, 14.8, 13, 10), jaw]
        patch(beard, 'mane', [0.5, 1, 0.69])
        if (field) {
            for (const s of sides) {
                const whiskers = [
                    [p(s * 0.2, 147.9, 15.4), p(s * 3.2, 147.4, 14.9), p(s * 5.4, 146, 13.4)],
                    [p(0, 149.65, 15.45), p(s * 3.4, 148.8, 14.55), p(s * 5.9, 148, 13.3)],
                ]
                patch(s > 0 ? whiskers : whiskers.map((row) => row.reverse()), r.pack ? 'padded' : 'stubble', [0.62, 1])
                face([p(s * 4, 147, 13.8), p(s * 8, 152, 10.5), p(s * 9, 156, 7), p(s * 7.6, 145, 9.6)], 'mane', true)
            }
            face([p(-3, 147.3, 14.8), p(0, 146.4, 15.2), p(3, 147.3, 14.8), p(0, 147.35, 15.2)], 'lip')
            face([p(-3, 147.3, 14.8), p(0, 147.35, 15.2), p(3, 147.3, 14.8), p(0, 148, 15.2)], 'shadow')
        }
    }
    if (r.bow) {
        const wrap = (h: number, d: number) => [
            p(-10, h - 1, 8),
            p(-6.5, h, 15),
            p(0, h + 1, d),
            p(6.5, h, 15),
            p(10, h - 1, 8),
        ]
        patch([wrap(140, 16), wrap(151, 18)], 'navy')
        if (field) patch([wrap(148, 18.4), wrap(151, 18.3)], 'blue', [0.6, 1])
    }
    if (field) {
        patch(
            [panel(150.4, 2.1, 16, 14.5, 0.35), panel(151.6, 2.1, 17.8, 14.7), panel(157.5, 1.3, 15.3, 13.5)],
            'skin',
            [0.55, 1, 0.87],
        )
        for (const s of sides) {
            // Recess the inner corners, shade the upper lid and leave
            // a sliver of sclera on both sides of the iris.
            const eye = (x: number, y: number, d = 0) => p(s * x, y, 14.95 - x * 0.255 + d)
            const front = (points: ReturnType<typeof p>[]) => (s > 0 ? points : points.reverse())
            face(
                front([
                    eye(1.75, 154.85),
                    eye(3.65, 154.32),
                    eye(5.85, 155.17, -0.32),
                    eye(4.4, 155.72),
                    eye(2.85, 155.6),
                ]),
                'boot',
            )
            face(
                front([
                    eye(1.1, 156.4, 0.79),
                    eye(4.6, 157.08, 0.73),
                    eye(7.3, 156.8, -0.45),
                    eye(4.9, 157.78, 0.8),
                    eye(1.35, 157.17, 0.95),
                ]),
                'mane',
            )
            if (near) {
                face(
                    front([
                        eye(2, 155, 0.14),
                        eye(3.7, 154.46, 0.16),
                        eye(5.45, 155.12, 0.09),
                        eye(4.32, 155.34, 0.16),
                        eye(3.02, 155.27, 0.15),
                    ]),
                    'linen',
                )
                face(
                    front([
                        eye(2.98, 155.57, 0.29),
                        eye(3.13, 154.67, 0.29),
                        eye(3.6, 154.44, 0.29),
                        eye(4.12, 154.64, 0.29),
                        eye(4.29, 155.57, 0.29),
                    ]),
                    'shadow',
                )
                face(
                    front([eye(1.9, 154.74), eye(4, 154.06, 0.31), eye(5.95, 155, 0.05), eye(3.72, 154.31, 0.23)]),
                    'skin',
                )
                face(
                    front([p(s * 0.48, 150.62, 16.3), p(s * 1.81, 150.77, 15.45), p(s * 1.24, 151.14, 16.37)]),
                    'stubble',
                )
                if (level === 0)
                    face(front([eye(3.25, 155.14, 0.34), eye(3.55, 155.15, 0.34), eye(3.32, 155.32, 0.34)]), 'ivory')
            }
            if (hood) {
                const fold = (h: number, x: number, z: number) => [
                    p(s * x, h, z),
                    p(s * (x + 1.8), h, z + 0.6),
                    p(s * (x + 4), h, z - 4),
                ]
                const edge = [fold(141, 6, 12), fold(151, 8, 11), fold(159, 7.6, 12), fold(160, 3.1, 14.2)]
                patch(s > 0 ? edge : edge.map((a) => a.reverse()), 'blue')
            }
        }
    }
}
