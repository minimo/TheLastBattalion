import type { Soldier } from '../../types/game'

// Twelve shared keys. Four describe a breath and a change of support,
// four turn the gaze in either direction and four carry a fatigued posture.
export function restingPose(frame: number) {
    const tired = frame >= 8
    const phase = frame % 4
    const breath = [0, 1, 0, -1][phase]!
    const sway = [0, -1, 0, 1][phase]!
    const look = frame >= 4 && frame < 8 ? [-0.32, -0.72, 0.32, 0.72][phase]! : 0
    return {
        breath,
        sway,
        look,
        lean: tired ? 0.17 - 0.049 * breath : -0.021 * breath,
        nod: tired ? 0.21 + 0.055 * breath : -0.045 * breath,
        lower: tired ? 3.5 - 1.5 * breath : -0.65 * breath,
    }
}

const cycle = [0, 1, 2, 3, 0, 4, 5, 4, 0, 3, 2, 1, 0, 6, 7, 6]
type Sample = { row: number; incline: number; blend: number }
export function restRows(out: Sample, start: number, s: Soldier, time: number, offset: number, detail: number) {
    // Stable per-soldier clocks. A replay seek or LOD change never restarts a breath.
    const phase = (time * (s.tired ? 2 : 1.25) + offset * 16) % 16
    const i = Math.floor(phase)
    const primary = s.tired ? 8 + (i & 3) : cycle[i & 15]!
    out.row = start + primary
    if (detail > 0) {
        const next = s.tired ? 8 + ((i + 1) & 3) : cycle[(i + 1) & 15]!
        out.incline = start + next
        out.blend = Math.fround((phase - i) * detail)
    }
}
