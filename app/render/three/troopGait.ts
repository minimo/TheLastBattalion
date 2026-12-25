import { METER } from '../../game/dimensions'
import type { Soldier } from '../../types/game'

export interface GaitState {
    wasMoving?: boolean
    travelTime?: number
    travel?: number
    lastPhase?: number
    bank?: number
    running?: boolean
    shift: number
    lastStep?: number
    runMix?: number
    lastTurn?: number
    facing?: number
    yield?: number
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

// Keep both feet at the same phase while the body changes stride. Advance
// only on simulation ticks. A camera cut or a seek must not replay a transition.
export function runWeight(state: GaitState, time: number) {
    const target = state.running ? 1 : 0
    const dt = time - (state.lastStep ?? -Infinity)
    state.lastStep = time
    if (state.runMix === undefined || dt < 0 || dt > 0.2) state.runMix = target
    else if (state.runMix !== target) {
        const step = dt / 0.18
        state.runMix += Math.max(-step, Math.min(step, target - state.runMix))
    }
    const t = state.runMix
    return t * t * (3 - 2 * t)
}

// Use the last actual footfall while braking. Residual simulation velocity
// must not advance the trailing foot after the order to halt.
export function travelWeight(state: GaitState, time: number, moving: boolean, smooth: boolean) {
    const target = moving ? 1 : 0
    const dt = time - (state.travelTime ?? -Infinity)
    // Replacing the action at the same timestamp is a pose edit. Sampling
    // the unchanged action again (pause or camera motion) preserves the blend.
    const replaced = dt === 0 && moving !== state.wasMoving
    state.wasMoving = moving
    state.travelTime = time
    if (!smooth || replaced || dt < 0 || dt > 0.2 || state.travel === undefined) state.travel = target
    else if (target !== state.travel) {
        const step = dt / (moving ? 0.16 : 0.2)
        state.travel += Math.max(-step, Math.min(step, target - state.travel))
    }
    const t = state.travel
    return t * t * (3 - 2 * t)
}

// Local animation only. Shield contact absorbs most of the impulse. The
// shoulder nearest the blow recoils first, then settles with a small return.
export function impactTurn(s: Soldier, time: number) {
    const hit = s.impact
    if (!hit || s.state === 'dead' || s.swing > 0.35) return 0
    const age = time - hit.time
    const duration = hit.shield ? 0.29 : 0.36
    if (age <= 0 || age >= duration) return 0
    const t = age / duration
    const impulse = Math.sin(t * Math.PI * 2) * (1 - t) ** 2
    return -hit.side * (hit.shield ? 0.18 : 0.39) * impulse
}

// Positive pitch folds the chest forwards. Rear hits drive the torso
// forwards instead of playing the same backwards recoil as a frontal hit.
export function impactPitch(s: Soldier, time: number) {
    const hit = s.impact
    if (!hit || !hit.front || s.state === 'dead' || s.swing > 0.35) return 0
    const t = (time - hit.time) / (hit.shield ? 0.29 : 0.36)
    if (t <= 0 || t >= 1) return 0
    const strength = hit.shield ? 0.055 : hit.front < 0 ? 0.42 : 0.09
    return -hit.front * strength * Math.sin(Math.PI * t) * (1 - t) * 1.7
}

// A unit turns its feet to follow a new route, including across ±pi. Stop
// damping at the start of an attack so the weapon always points at the target.
export function movementHeading(state: GaitState, s: Soldier, time: number, mounted: boolean) {
    const dt = time - (state.lastTurn ?? -Infinity)
    state.lastTurn = time
    const goal = s.heading
    const settling = !mounted && !s.moving && !!state.travel && !s.weaponReady && !s.task &&
        s.state !== 'fight' && s.state !== 'assault'
    if ((!s.moving && !settling) || s.state === 'dead' || s.swing) {
        state.facing = undefined
        state.bank = 0
        state.yield = 0
        return s.impact ? goal + impactTurn(s, time) : goal
    }
    if (state.facing === undefined || dt < 0 || dt > 0.2) {
        state.facing = goal
        state.bank = 0
        state.yield = 0
    } else if (dt > 0) {
        if (goal === state.facing && !s.yieldSide && !state.yield && !state.bank && !s.impact) return goal
        const d = goal - state.facing
        const turn = Math.abs(d) > Math.PI ? Math.atan2(Math.sin(d), Math.cos(d)) : d
        const limit = dt * (mounted ? 5.5 : 9)
        state.facing = Math.abs(turn) <= limit ? goal : state.facing + Math.sign(turn) * limit
        // Bank the chest slightly into the turn, then unwind over several steps.
        const target = Math.max(-1, Math.min(1, turn / limit)) * (state.running ? 0.085 : 0.045)
        const bank = (state.bank ?? 0) + (target - (state.bank ?? 0)) * Math.min(1, dt * 12)
        state.bank = Math.abs(bank) < 0.001 ? 0 : bank
        const lean = state.yield ?? 0
        state.yield = lean + ((s.yieldSide ?? 0) - lean) * Math.min(1, dt * 10)
    }
    return state.facing + (state.yield ?? 0) * (mounted ? 0.09 : 0.23) + impactTurn(s, time)
}
