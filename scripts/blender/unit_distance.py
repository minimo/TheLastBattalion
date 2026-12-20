"""Silhouettes for the shadowless batches. Use closed volumes for thin limbs and weapons.
All coordinates are in the same rest pose as the detailed unit, before pivot subtraction.
"""
from unit_kit import Part


def shaft(part, start, end, radius, surface):
    part.tube([(start, radius, radius), (end, radius, radius)], 3, surface, (True, True))


def weapon(part, name):
    x, y, _ = part.pivot
    mounted = name in ('humanCavalry', 'wolfRider')
    human = name.startswith('human')
    hand = (x + .35, y - (2.5 if not human and not mounted else 1.9), 1.8)
    shaft(part, part.pivot, hand, .83 if human else 1.05, 'iron' if human else 'hide')
    x, y, z = hand
    if name.endswith('Pikeman') or mounted:
        tip = 16 if mounted else 19
        shaft(part, (x, y - .6, -5 if mounted else -6.5), (x, y + (2 if mounted else 0), tip), .32, 'wood')
    elif name.endswith('Porter'):
        shaft(part, (x, y - 2.5, z), (x, y + 3, z), .32, 'wood')
    elif name == 'humanInfantry':
        part.cone(hand, (x + 2, 17, 3.8), .59, 4, 'blade')
    else:
        shaft(part, (x, y - 1.5, z), (x, y + 5.1, z), .38, 'wood')
        shaft(part, (x, y + 5, .6), (x, y + 5, 4.2), .91, 'iron')


def foot(name, parts, top):
    human, orc = name.startswith('human'), name.startswith('orc')
    archer = name.endswith('Archer')
    body = parts['body']
    skin = 'skin' if human else 'hide' if orc else 'goblin'
    armored = name.endswith(('Infantry', 'Pikeman'))
    chest = ('steel' if human else 'rust') if armored else 'leather'
    head = ('steel' if armored or name.endswith('Engineer') else 'faction' if archer else 'felt') if human else skin
    width = 3.95 if orc else 2.5
    neck = 13 if not name.startswith('goblin') else 12.2
    # Hip band keeps the army colour visible even from behind.
    body.rings([(6.8, width * .85, 1.6, 0, 0), (8.6, width * .8, 1.6, 0, 0),
                (neck, width, 2.25 if orc else 1.5, 0, .3 if orc else 0)],
               4, ['faction', chest], (True, True))
    r = 1.45 if human else 1.85
    body.rings([(neck - .2, r, r, 0, 0 if human else .8), (top - .9, r * 1.1, r * 1.1, 0, .18 if human else 1.1),
                (top, r * .52, r * .65, 0, 0 if human else .85)],
               4, head, (True, True))
    for sign, role in [(-1, 'legL'), (1, 'legR')]:
        leg = parts[role]
        x, y, _ = leg.pivot
        radius = 1.13 if orc else .84
        leg.rings([(.2, radius * .8, .93, x + sign * .24, .28 - sign * .32),
                   (3.9, radius, radius, x + sign * .2, .45), (y, radius * 1.16, radius, x, 0)],
                  4, 'iron' if human and armored else 'cloth' if human else skin, (True, False))
    if armored:
        x = -3.65 if orc else -2.6
        body.rings([(7, 1.65 if name.endswith('Pikeman') else .45, .6, x, 1.9), (12, 2.95 if orc else 2.45, .66, x, 1.9)],
                   4, 'faction', (True, True))
    if name.endswith(('Porter', 'Engineer')):
        body.box((0, 10.65, -2), (4.8, 4.7, 2.25), 'log')
    arms = parts['carry'] if archer else body
    x = -3.45 if orc else -2.2
    shaft(arms, (x * .84, neck - .55, 0), (x, 9, .85), .97 if orc else .79, skin if not human else 'cloth')
    if archer:
        shaft(arms, (-x * .84, neck - .55, 0), (-x, 8.5, .65), .79, skin if not human else 'cloth')
        arms.tube([((x, 3.8, -.35), .2, .2), ((x, 9, .85), .35, .35),
                   ((x, top - 2, -.35), .2, .2)], 3, 'wood', (True, True))


def mounted(name, parts, top):
    horse = name == 'humanCavalry'
    body = parts['body']
    hide = 'coat' if horse else 'fur'
    y = 9.7 if horse else 8.85
    body.tube([((0, y, -5), 2.3, 2.55), ((0, y, 0), 3, 3.65), ((0, y + .5, 4.6), 2.5, 2.8)],
              4, hide, (True, True))
    # High neck and downturned muzzle on the horse, low ruff and long snout on the wolf.
    crest = (0, 15.4, 5.6) if horse else (0, 11.2, 7.1)
    nose = (0, 13.5, 8.6) if horse else (0, 10.2, 10.4)
    body.tube([((0, y, 3.45), 1.85, 2.1), (crest, 1.32, 1.65), (nose, .77, .92)],
              4, hide, (False, True))
    body.cone((0, y + .55, -4.3), (0, 5, -6.6 if horse else -8.4), .9, 4, 'mane' if horse else hide)
    body.box((0, y + .5, -.3), (5.15, 3.75, 5.4), 'faction')
    neck = 18.3 if horse else 16
    body.rings([(y + 2.2, 2.25, 1.6, 0, 0), (neck, 2.65 if horse else 3.5, 1.8, 0, 0)],
               4, 'steel' if horse else 'rust', (True, True))
    body.rings([(neck - .2, 1.65, 1.6, 0, .3), (top - 1.25, 1.55, 1.55, 0, .4),
                (top, .66, .74, 0, 0)],
               4, 'iron' if horse else 'hide', (False, True))
    shaft(body, (-1.8, neck - .8, 0), (-1.6, neck - 3, 2), .86, 'iron' if horse else 'hide')
    for role in ['mountFront', 'mountBack']:
        leg = parts[role]
        _, h, z = leg.pivot
        for x in [-1.4, 1.4]:
            leg.rings([(.2 if horse else .02, .49, .7, x, z),
                       (h * .58, .57, .68, x, z + (.8 if z < 0 else -.1)),
                       (h + 1.1, .99, 1.18, x, z)],
                      4, hide, (True, False))


def silhouettes(name, sources, top):
    parts = {role: Part(role, tuple(source['game_pivot'])) for role, source in sources.items()
             if 'carry' not in sources or role not in ('weapon', 'nock')}
    if 'mountFront' in parts:
        mounted(name, parts, top)
    else:
        foot(name, parts, top)
    if 'weapon' in parts:
        weapon(parts['weapon'], name)
    return parts
