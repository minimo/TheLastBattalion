import * as THREE from 'three'
import { gaitPhase, type GaitState } from './troopGait'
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
    row = 0
    incline = 0
    blend = 0
    sample(clips: GuardClips, s: Soldier, time: number, surface: Surface, sampleSlope = true, offset = 0) {
        let state = this.history.get(s)
        if (!state) {
            state = { hp: s.hp, hit: -Infinity, shift: 0 }
            this.history.set(s, state)
        }
        if (state.hp > s.hp) state.hit = time
        state.hp = s.hp
        this.travelling = false
        this.incline = this.blend = 0
        const combat = s.state === 'fight' || s.state === 'assault'
        if (s.state === 'dead') {
            this.row = clips.Fall.start + THREE.MathUtils.clamp(Math.round((time - s.deathTime) * 60), 0, clips.Fall.frames)
        } else if (s.swing > 0) {
            // The simulation applies damage at 0.45 s remaining. Contact is frame 12.
            this.row = clips.Strike.start + Math.round((0.65 - Math.min(0.45, s.swing)) * 60)
        } else if (combat && !s.moving && s.attackTimer > 0 && s.attackTimer <= 0.2) {
            this.row = clips.Strike.start + Math.round((0.2 - s.attackTimer) * 60)
        } else if (time - state.hit < 0.55) {
            this.row = clips.Hit.start + Math.round((time - state.hit) * 60)
        } else if (s.moving) {
            this.travelling = true
            const phase = gaitPhase(state, s, s.vx * s.vx + s.vy * s.vy, false, 0.01, offset)
            const name = state.running ? 'Run' : 'Walk'
            const frame = Math.round(phase * clips[name].frames)
            this.row = clips[name].start + frame
            if (!sampleSlope) return
            const dx = Math.sin(s.heading),
                dz = Math.cos(s.heading)
            const grade = (surface(s.x + dx, s.y + dz) - surface(s.x - dx, s.y - dz)) / 2
            if (Math.abs(grade) > 0.005) {
                const slopeClip = grade > 0 ? (`${name}Up` as const) : (`${name}Down` as const)
                this.incline = clips[slopeClip].start + frame
                this.blend = Math.fround(Math.min(1, Math.abs(grade) / slope10))
            }
        } else {
            const clip = combat ? clips.Block : clips.Idle
            this.row = clip.start + ((Math.floor(time * 60) + s.id * 37) % clip.frames)
        }
    }
}
