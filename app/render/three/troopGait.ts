import { METER } from '../../game/dimensions'
import type { Soldier } from '../../types/game'

export interface GaitState {
    running?: boolean
    shift: number
}

// World distance covered between successive landings of the same foot.
export function strideLength(rider: boolean, run: boolean, scale: number) {
    return (rider ? (run ? 300 : 185) : run ? 195 : 124) * scale * METER
}

// Keep the footfall phase when changing speed. Re-dividing the entire distance
// by a new stride would put a different foot on the ground after a long march.
export function gaitPhase(
    state: GaitState,
    s: Soldier,
    speedSquared: number,
    rider: boolean,
    scale: number,
    offset: number,
) {
    const running = speedSquared > (rider ? (state.running ? 121 : 169) : state.running ? 64 : 100)
    const cycles = s.gait / strideLength(rider, running, scale)
    if (state.running !== running) {
        if (state.running !== undefined) {
            const shift = state.shift + s.gait / strideLength(rider, state.running, scale) - cycles
            state.shift = shift - Math.floor(shift)
        }
        state.running = running
    }
    const phase = cycles + state.shift + offset
    return phase - Math.floor(phase)
}
