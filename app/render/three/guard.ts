import * as THREE from 'three'
import { sampleFall } from './troopFall'
import { restRows } from './troopRest'
import { gaitPhase, movementHeading, runWeight, travelWeight, type GaitState } from './troopGait'
import type { Soldier } from '../../types/game'
import type { GuardClips } from './guardModel'

// The two expensive levels are capped. The remaining levels have no soldier limit.
export const GUARD_LOD = {
    enter: [182, 126, 56, 19],
    exit: [154, 106, 44, 15],
    high: 2,
    close: 12,
} as const

const slope10 = Math.tan(Math.PI / 18)
type Surface = (x: number, z: number) => number

// Rows address the baked 60 Hz texture. Distance, never wall time, drives footfalls.
export class GuardMotion {
    private history = new WeakMap<Soldier, GaitState & { hp: number; hit: number }>()
    travelling = false
    heading = 0
    bank = 0
    upper = -1
    crossfade = false
    row = 0
    incline = 0
    blend = 0
    sample(clips: GuardClips, s: Soldier, time: number, surface: Surface, sampleSlope = true, offset = 0, detail = 0) {
        let state = this.history.get(s)
        if (!state) {
            state = { hp: s.hp, hit: -Infinity, shift: 0 }
            this.history.set(s, state)
        }
        if (state.hp > s.hp) state.hit = time
        state.hp = s.hp
        this.bank = 0
        this.upper = -1
        this.crossfade = false
        // A resting formation needs no turn history until its first step.
        this.heading = sampleSlope && (s.moving || state.facing !== undefined || s.impact)
            ? movementHeading(state, s, time, false)
            : s.heading
        this.travelling = false
        this.incline = this.blend = 0
        const combat = s.state === 'fight' || s.state === 'assault'
        const age = time - (s.impact?.time ?? state.hit)
        const block = s.impact?.shield
        const moving = !!s.moving
        const smoothStop = sampleSlope && !combat && !s.swing && !s.task && !s.weaponReady &&
            s.state !== 'dead' && age >= 0.55
        const travel = travelWeight(state, time, moving, smoothStop)
        const windup = 0.2 + offset * 0.05
        if (s.state === 'dead') {
            sampleFall(this, s, time, 0, false, offset, clips)
        } else if (age >= 0 && age < (block ? 0.38 : 0.55) && s.swing <= 0.35) {
            const clip = block ? clips.Block : (s.impact?.side ?? 0) > 0 ? clips.HitRight : clips.Hit
            this.row = clip.start + Math.round((clip.frames * age) / (block ? 0.38 : 0.55))
        } else if (!s.moving && !s.swing && s.weaponReady && s.weaponReady < 1) {
            this.row = Math.fround(clips.Draw.start + clips.Draw.frames * s.weaponReady)
        } else if (s.swing > 0 || (combat && !s.moving && s.attackTimer > 0 && s.attackTimer <= windup)) {
            const clip = (s.crowding ?? 0) >= 0.45 ? clips.CloseStrike : clips.Strike
            const frame =
                s.swing > 0
                    ? 12 + (clip.frames - 12) * THREE.MathUtils.clamp((0.45 - s.swing) / (0.45 - 0.06 * offset), 0, 1)
                    : 12 * (1 - s.attackTimer / windup)
            this.row = clip.start + Math.round(frame)
        } else if (travel > 0) {
            this.travelling = true
            const phase = !moving && state.lastPhase !== undefined
                ? state.lastPhase : gaitPhase(state, s, s.vx * s.vx + s.vy * s.vy, false, 0.01, offset)
            state.lastPhase = phase
            if (smoothStop) this.bank = (state.bank ?? 0) * travel
            if (travel < 1) {
                const step = state.running ? clips.Run : clips.Walk
                restRows(this, clips.Rest.start, s, time, offset, 0)
                this.incline = this.row
                this.row = step.start + Math.round(phase * step.frames) % step.frames
                this.blend = 1 - travel
                this.crossfade = true
                return
            }
            const ready = s.weaponReady ?? 0
            const gait = state.running ? 'Run' : 'Walk'
            const name = ready >= 0.67 ? (`Armed${gait}` as const) : gait
            // The last row duplicates the first. Keep the fractional frame
            // in guardRoot.w so slope and time can be blended independently.
            const clip = clips[name]
            this.row = Math.fround(clip.start + phase * clip.frames)
            if (this.row === clip.start + clip.frames) this.row = clip.start
            if (ready > 0 && ready < 1) {
                // The sword must follow the scabbard mouth, not travel in a
                // straight line between hip and hand. Layer Draw over the legs.
                this.upper = clips.Draw.start + clips.Draw.frames * ready
            }
            if (!sampleSlope) return
            const run = runWeight(state, time)
            if (run > 0 && run < 1) {
                const walk = ready >= 0.67 ? clips.ArmedWalk : clips.Walk
                const sprint = ready >= 0.67 ? clips.ArmedRun : clips.Run
                this.row = Math.fround(walk.start + phase * walk.frames)
                this.incline = sprint.start + Math.floor(phase * sprint.frames)
                this.blend = run
                this.crossfade = true
                return
            }
            const dx = Math.sin(this.heading),
                dz = Math.cos(this.heading)
            const grade = (surface(s.x + dx, s.y + dz) - surface(s.x - dx, s.y - dz)) / 2
            if (Math.abs(grade) > 0.005) {
                const slopeClip = grade > 0 ? (`${name}Up` as const) : (`${name}Down` as const)
                this.incline = clips[slopeClip].start + Math.floor(this.row) - clip.start
                this.blend = Math.fround(Math.min(1, Math.abs(grade) / slope10))
            }
        } else if (combat) {
            // Keep the sword drawn and breathe behind a partially raised shield.
            const phase = (time * 3 + s.id * 3) % 8
            this.row = Math.fround(clips.Block.start + 5 + Math.abs(phase - 4))
        } else restRows(this, clips.Rest.start, s, time, offset, detail)
    }
}
