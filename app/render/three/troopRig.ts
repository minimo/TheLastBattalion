import * as T from 'three'
import { DIMENSIONS, METER } from '../../game/dimensions'
import type { Army, UnitType } from '../../types/game'

// Rest coordinates in cm. +Z points towards the enemy. All five meshes and
// the animation bake are built around these same landmarks.
export const point = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
// Shared by the staff mesh and contact solver, in rest-space centimetres.
export const staffTip = (hand: T.Vector3) => point(hand.x, 7, hand.z + 14)
// Pack carriers use the archer's otherwise unused projectile joint for a satchel.
export const satchel = () => point(-30, 99, -12)
// Shared by the shaft, grip and the pin at the trailing corner of the flag.
export const lanceLength = (mounted: boolean) => (mounted ? 212 : 192)
export const lanceSlope = (mounted: boolean) => (mounted ? 0.1 : 0.23)
export const B = {
    chest: 0,
    head: 1,
    left: 2,
    right: 5,
    hip: 8,
    arrow: 14,
    parcel: 14,
    string: 15,
    mount: 17,
    muzzle: 18,
    tail: 19,
    limb: 20,
} as const
export const bones = 32
export const types: UnitType[] = ['infantry', 'pikeman', 'archer', 'supply', 'engineer', 'cavalry', 'scout']
export const sides = [-1, 1] as const

function skeleton(owner: Army, type: UnitType, id: number) {
    const human = owner === 'player',
        bow = type === 'archer',
        pack = type === 'supply',
        pike = type === 'pikeman'
    const rider = type === 'cavalry' || type === 'scout',
        wolf = rider && !human
    const goblin = !human && (bow || pack),
        orc = !human && !goblin
    const h = DIMENSIONS.height
    const height = rider ? (human ? h.humanRider : h.wolfRider) : human ? h.human : goblin ? h.goblin : h.orc
    const scale = height / (rider ? 240 : 175)
    const wide = orc ? 1.28 : goblin ? 0.9 : bow || pack ? 0.94 : 1
    const rise = rider ? 65 : 0
    const lean = orc ? 12 : goblin ? 15 : pack ? 10 : 5
    const shoulderY = (human ? 136 : 131) + rise
    const neck = point(0, shoulderY + 9, lean + 3)
    const arms = sides.map((s) => {
        const left = s < 0
        const shoulder = point(s * 21 * wide, shoulderY, lean + (left ? 5 : -5))
        let hand = point(s * 28 * wide, 113 + rise, 36)
        if (bow) hand = left ? point(-7, 144, 68) : point(-7, 148, 10)
        else if (rider)
            hand = left ? point(-12, 175, 43) : type === 'scout' ? point(13, 175, 42) : point(34 * wide, 181, 31)
        else if (pack) hand = left ? point(-17, 121, lean + 23) : point(33, 106, 35)
        else if (type === 'engineer') hand = left ? point(-21, 92, 28) : point(34 * wide, 112, 34)
        else if (left) hand = point(-24 * wide, 116, 41)
        else if (pike) hand = point(31 * wide, 104, 17)
        // The right hand is also the arrow nock in bind space. Keep the
        // elbow forward so both arm segments have anatomical lengths.
        const elbow = bow
            ? left
                ? point(-22, 142, 38)
                : human ? point(21, 147, 29) : point(17, 148, 36)
            : point(s * 31 * wide, shoulderY - 29, lean + (left ? 10 : -5))
        return { shoulder, elbow, hand }
    })
    const legs = sides.map((s) => ({
        hip: point(s * (rider ? 20 : 11 * wide), 88 + rise, 0),
        knee: rider ? point(s * 43, 118, 25) : point(s * 15 * wide, 48, s < 0 ? 16 : 3),
        ankle: rider ? point(s * 44, 80, 6) : point(s * 17 * wide, 9, s < 0 ? 12 : -12),
    }))
    const limbs = [1, -1].flatMap((front) =>
        sides.map((s) => {
            const z = front * (wolf ? 50 : 55),
                x = s * (wolf ? 19 : 21)
            const hip = point(x, 115, z)
            const joint = point(x, 58, z + (front < 0 ? (wolf ? -21 : -13) : wolf ? -8 : 1))
            const foot = point(x, 10, z + s * 6)
            return { hip, joint, foot }
        }),
    )
    return {
        id,
        owner,
        type,
        human,
        bow,
        pack,
        pike,
        lancer: type === 'cavalry',
        rider,
        wolf,
        goblin,
        orc,
        height: height * METER,
        scale,
        wide,
        rise,
        lean,
        shoulderY,
        neck,
        // A bow needs all three projectile joints. Other rigs can put the
        // hem here without growing the atlas or changing the vertex layout.
        hem: bow ? B.mount : pack ? B.parcel + 1 : B.arrow,
        pennant: pike || type === 'cavalry' ? B.arrow + 1 : undefined,
        arms,
        legs,
        limbs,
        name: (human ? 'human' : goblin ? 'goblin' : wolf ? 'wolf' : 'orc') + '-' + type,
        radius: Math.max(10, (rider ? 345 : pike ? 308 : 245) * scale * METER),
    }
}
export type TroopRig = ReturnType<typeof skeleton>
let next = 0
const army = (owner: Army) =>
    Object.fromEntries(
        types.map((t) => [t, skeleton(owner, t, owner === 'player' && t === 'infantry' ? -1 : next++)]),
    ) as Record<UnitType, TroopRig>
export const rigs = { player: army('player'), cpu: army('cpu') }
export const troops = Object.values(rigs)
    .flatMap((a) => Object.values(a))
    .filter((r) => r.id >= 0)
