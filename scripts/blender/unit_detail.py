"""Finish the study meshes in game coordinates before UV projection and AO.
The studies, rest heights and joint pivots stay editable and unchanged.
"""
from mathutils import Vector
from unit_kit import Part


def boots(part, sign, armored):
    # A low toe, raised instep and a fitted ankle. Replace two 32-triangle
    # round boots with 20-triangle shoes and spend the difference above the waist.
    x = sign * 1.30
    z = (.42 if sign < 0 else -.30) if armored else (.36 if sign < 0 else -.25)
    loops = []
    for heel, toe, front, rear, w1, w2 in [
        (.22, .22, 1.39, -.59, .47, .50),
        (.92, .64, 1.48, -.63, .49, .54),
        (1.72, 1.64, .46, -.46, .39, .4),
    ]:
        loops.append([part.vertex((x + dx, y, z + dz)) for dx, y, dz in [
            (w1, toe, front), (w2, heel, rear), (-w2, heel, rear), (-w1, toe, front)]])
    part.loops(loops, ['boot', 'iron' if armored else 'leather'], (True, True))


def harness(body):
    # Embossed chevron following the centre crease of the breastplate.
    for side in (-1, 1):
        body.patch([(0, 10.34, 1.44), (side * 1.42, 11.46, 1.09),
                    (side * 1.42, 11.72, 1.10), (0, 10.68, 1.49)], 'edge')
        body.patch([(0, 10.68, 1.49), (side * 1.42, 11.72, 1.10),
                    (side * 1.22, 11.70, 1.17), (0, 10.87, 1.5)], 'iron')
        # Narrow fluted cheeks catch light below the sight slit.
        body.patch([(side * .08, 14.42, 1.37), (side * .73, 14.64, 1.09),
                    (side * .75, 14.78, 1.08), (side * .08, 14.59, 1.36)], 'steel')
    body.rings([(12.63, 1.36, 1.2, 0, -.06), (13.24, 1.01, .87, 0, -.06)], 6, 'iron')


def jerkin(body, archer):
    for side in (-1, 1):
        # Leather straps under the pack, or a folded cloth cowl over the quiver strap.
        if archer:
            body.fan([(0, 12.94, .82), (side * 1.38, 13.28, .2),
                      (side * 1.69, 12.56, .61), (0, 11.85, 1.13)],
                     (side * .63, 12.57, 1.19), 'faction')
        else:
            body.patch([(side * .94, 12.98, .18), (side * 1.29, 12.88, .1),
                        (side * 1.26, 11.55, 1.24), (side * .96, 11.58, 1.29)], 'strap')
            body.patch([(side * 1.26, 11.55, 1.24), (side * .96, 11.58, 1.29),
                        (side * .81, 8.72, 1.33), (side * 1.07, 8.72, 1.27)], 'strap')
        # Brows and a tapered jaw frame the open face.
        body.patch([(side * .12, 14.90, 1.16), (side * .62, 14.99, 1.05),
                    (side * .58, 15.09, 1.03), (side * .14, 14.99, 1.16)], 'strap')
        body.fan([(0, 13.35, .93), (side * .55, 13.8, .86), (side * .73, 14.34, .78),
                  (side * .38, 14.04, 1.09), (0, 13.92, 1.16)], (side * .19, 13.73, 1.18), 'leather')


def saddle(body, horse):
    # A tapered seat replace two intersecting boxes.
    y = 12.1 if horse else 11.35
    body.rings([(y, 2.1, 2.24, 0, -.42), (y + .59, 1.93, 2.13, 0, -.43)],
               4, 'leather', (True, True))
    for side in [-1, 1]:
        if horse:
            body.patch([(side * .75, 15.85, 5.43), (side * .77, 15.84, 5.69),
                        (side * .75, 14.92, 6.49), (side * .75, 14.79, 6.33)], 'strap', (side, 0, 0))
            body.patch([(side * .63, 13.79, 8.16), (side * .64, 14.05, 7.97),
                        (0, 14.64, 8.13), (0, 14.48, 8.31)], 'strap', (side, 1, 1))
            body.patch([(side * .65, 13.88, 8.31), (side * .65, 14.13, 8.16),
                        (side * .65, 13.94, 7.97), (side * .65, 13.68, 8.14)], 'gold', (side, 0, 0))
        else:
            for y0, z in [(11, 5.1), (10.4, 5.6)]:
                body.cone((side * 1.15, y0, z), (side * 2.1, y0 - 1.3, z - 1.35), .65, 3, 'furLight')


def hone(part, name):
    """Shape the diamond cross section around the existing blade axis, away from the grip."""
    frames = {
        'humanInfantry': ((3.05, 10.64, 1.99), (.30, .91, .28)),
        'humanPikeman': ((2.9, 9.6, 0), (0, 0, 1)),
        'humanCavalry': ((2.85, 15.2, 2), (0, .12, 1)),
    }
    if name not in frames:
        return
    origin, axis = map(Vector, frames[name])
    axis.normalize()
    width = Vector((1, 0, 0))
    width = (width - axis * width.dot(axis)).normalized()
    depth = width.cross(axis)
    blade = {i for face, mat in zip(part.faces, part.materials) if mat == 'edge' for i in face}
    for i in blade:
        p = part.vertices[i]
        offset = p - origin
        along = offset.dot(axis)
        if along < .75: continue  # the gauntlet also uses bright steel
        # Flare the base of the sword, widen the leaf of the spear and raise the central spine.
        gain = (.18 if along < 2 else -.08) if name == 'humanInfantry' else .18
        p += width * (gain * offset.dot(width)) + depth * (.36 * offset.dot(depth))


def finish(name, role, mesh, points, materials):
    """Reshape the connected layers together to keep plates, eyes and straps aligned."""
    human = name.startswith('human')
    horse = name == 'humanCavalry'
    mounted = horse or name == 'wolfRider'
    armored = name in ('humanInfantry', 'humanPikeman')
    part = Part(role, (0, 0, 0))
    part.vertices = [p.copy() for p in points]
    for face, material in zip(mesh.polygons, materials):
        coords = [points[i] for i in face.vertices]
        if human and role.startswith('leg') and max(p.y for p in coords) < 1.8:
            continue
        if mounted and role == 'body' and material in ('leather', 'bone'):
            # Seat and cantle only. Leave reins, riders and the girth alone.
            base = 12.1 if horse else 11.35
            if all(1.24 <= abs(p.x) <= 1.46 and base <= p.y <= base + 1.25 and -2.2 <= p.z <= 1.2 for p in coords):
                continue
        if role == 'body' and material == 'rust' and all(9.7 <= p.y <= 13.1 and p.z >= 1.7 for p in coords):
            # Alternating facets on the lower edge of each hammered breastplate.
            if min(p.y for p in coords) < 10.1:
                material = 'iron'
        part.face(face.vertices, material)
    for p in part.vertices:
        x, y, z = p
        if role.startswith('leg'):
            # Stronger thighs, shaped calves, knees forward of the ankle.
            bulk = 1.19 if human else 1.07
            if y < 1.9: bulk = 1.04
            hip = (1 if x > 0 else -1) * (1.23 if human else 1.55)
            p.x = hip + (x - hip) * bulk
            p.z = z * bulk + (.22 if 3.4 < y < 5.6 else -.09 if 2 < y < 3.4 else 0)
        elif role.startswith('mount'):
            # Give the fetlocks, forearms and hocks weight while preserving hoof contact.
            axis = 1.4 if x > 0 else -1.4
            p.x = axis + (x - axis) * (1.32 if y > 4 else 1.2)
        elif role == 'body':
            if mounted:
                if y < 12 and abs(z) > 2.8 and abs(x) < 2.05:
                    p.x *= 1.14
                if horse and z > 4 and y >= 12:
                    p.x *= 1.1
                if horse and y >= 18.5:
                    p.x *= 1.1
                    p.z += .19
            elif human:
                if y >= 13.35 and abs(x) < 1.95 and z > -1.5:
                    p.x *= 1.07
                    p.z += .17
                if armored and abs(x) <= 2.19 and 9 <= y <= 12 and abs(z) <= 1.45:
                    if y < 11:
                        p.x *= .94
                    else:
                        p.x *= 1.05
                        p.z *= 1.13 if abs(x) < .01 else 1.03
            else:
                if y > 13.5 and z > -.9:
                    p.z += .19 * (y - 13.5)
                if 9 < y < 13.45 and abs(x) < 2.8 and not (x < -1 and z >= 1.95):
                    p.z *= 1.07 if y > 11 else .95
                if 5 < y < 8 and abs(x) < 1.5 and abs(z) < 2:
                    p.x *= .85
    if role == 'weapon':
        hone(part, name)
    if human and role.startswith('leg'):
        boots(part, -1 if role == 'legL' else 1, armored)
    if role == 'body':
        if mounted:
            saddle(part, horse)
        elif armored:
            harness(part)
        elif human:
            jerkin(part, name == 'humanArcher')
    return part
