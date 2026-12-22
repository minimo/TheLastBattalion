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
    const p = (x: number, y: number, z: number) => v(x, y + r.rise, z + r.lean + 4)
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
    const columns = [16, 12, 8, 6][level]!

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
    patch(crown, cloth)
    face(cap.slice(0, -1), cloth)
    const back = [arc(142, 13, 14, -1, 0.72, -1)]
    if (field) back.push(arc(151, 12.5, 15, -1, 0.72))
    back.push(arc(brim, 12.2, 15, 0, 0.72, 1.5))
    patch(back, cloth, [0.63, 0.87, 1])
    patch([arc(brim - 1.6, 12.55, 15.7, 0, 0, 1.5), arc(brim + 0.65, 12.55, 15.7, 0, 0, 1.5)], hood ? 'blue' : 'bronze')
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
            for (const s of sides) face([p(0, 176, -4), p(4 * s, 171, -17), p(0, 164, -30), p(0, 174, -18)], 'blue', true)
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
    const jaw = row(148, 7.8, 14.4, 13.6, 11)
    const cheeks = row(153, 9, 14.7, 14, 11.7)
    const faceRows = [jaw, cheeks]
    if (near) faceRows.splice(1, 0, row(150, 8.3, 14.6, 13.1, 11.4))
    if (field) faceRows.push(row(155, 9, 14, 12.7, 10.8), row(157, 9.2, 15, 14, 11.6))
    faceRows.push(row(161, 8.9, 12.6, 11, 9))
    patch(faceRows, 'skin', near ? [0.75, 0.89, 1, 0.45, 0.87, 0.54] : undefined)
    if (!r.bow) {
        const chin = row(r.pack ? 140 : 142, 4.6, 12.5, 11.3, 8)
        const beard = [chin, row(145, 7.7, 14.8, 13, 10), jaw]
        patch(beard, 'mane')
        if (field) {
            for (const s of sides) {
                face(
                    [p(0, 149.6, 15.5), p(s * 4.8, 147.7, 13.7), p(s * 5.6, 145.6, 13.4), p(s * 0.4, 148, 15.2)],
                    'padded',
                    true,
                )
                face([p(s * 4, 147, 13.8), p(s * 8, 152, 10.5), p(s * 9, 156, 7), p(s * 7.6, 145, 9.6)], 'mane', true)
            }
            face([p(-3, 147, 14.7), p(0, 146.2, 15), p(3, 147, 14.7), p(0, 147.5, 15.1)], 'skin')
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
            [panel(151, 2.1, 16, 14, 0.4), panel(152, 1.8, 17.5, 14), panel(157.5, 1.2, 15, 13.5)],
            'skin',
            [0.55, 1, 0.87],
        )
        for (const s of sides) {
            const eye = (x: number, y: number, d = 0) => p(s * x, y, 14.5 - x * 0.22 + d)
            face([eye(1.9, 154.8), eye(3.2, 155.6), eye(5.7, 155.5, -0.5), eye(3.9, 154.35)], 'boot', true)
            face(
                [
                    eye(0.85, 156.3, 0.85),
                    eye(1.1, 157.3, 1.05),
                    eye(4.7, 157.9, 0.85),
                    eye(7.6, 157, -0.7),
                    eye(4.3, 157, 0.97),
                ],
                'mane',
                true,
            )
            if (near) {
                face(
                    [eye(2.1, 154.95, 0.17), eye(3.4, 155.43, 0.18), eye(4.9, 155.18, 0.14), eye(3.7, 154.63, 0.18)],
                    'linen',
                    true,
                )
                face(
                    [eye(3.1, 154.6, 0.31), eye(4.25, 154.6, 0.31), eye(4.25, 155.55, 0.31), eye(3.1, 155.55, 0.31)],
                    'shadow',
                    true,
                )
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
