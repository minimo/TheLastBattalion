import { describe, expect, it, vi } from 'vitest'
import type { WebGLRenderer } from 'three'
import { createRenderProfile, distribution } from './renderProfile'

function harness(gpu: boolean) {
    const gl = {
        getExtension: () => gpu ? { TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 } : null,
        QUERY_RESULT_AVAILABLE: 3, QUERY_RESULT: 4,
        createQuery: vi.fn(() => ({})), deleteQuery: vi.fn(), beginQuery: vi.fn(), endQuery: vi.fn(),
        getParameter: vi.fn(() => false),
        getQueryParameter: vi.fn((_: unknown, key: number): boolean | number => key === 3 ? true : 4_500_000),
    }
    const renderer = {
        getContext: () => gl,
        info: { memory: { geometries: 8, textures: 3 }, render: { calls: 10, triangles: 100 } },
    }
    const profile = createRenderProfile(renderer as unknown as WebGLRenderer)
    const frame = (time: number) => {
        profile.begin(time)
        profile.end({ frameCpuMs: 3, simulationMs: 1, labelsMs: .3, armyMs: .5, renderSubmitMs: 1 })
    }
    return { profile, frame, gl }
}

describe('描画計測', () => {
    it('中央値と遅いフレームを分ける', () => {
        expect(distribution([])).toBeNull()
        expect(distribution(Array.from({ length: 100 }, (_, i) => 100 - i))).toEqual({ count: 100, median: 50, p95: 95 })
    })
    it('GPU計測非対応の環境でもフレーム間隔からFPSを算出する', () => {
        const { profile, frame, gl } = harness(false)
        frame(1)
        profile.api.start()
        frame(10); frame(30); frame(50)
        expect(profile.api.stop()).toMatchObject({
            fps: 50, frameMs: { median: 20, count: 2 }, cpuMs: { median: 3, count: 3 },
            labelsMs: { median: .3, count: 3 }, armyMs: { median: .5, count: 3 },
            gpuMs: null, gpuTimerSupported: false, drawCalls: { median: 10 }, textures: 3,
        })
        expect(gl.createQuery).not.toHaveBeenCalled()
    })
    it('詳細を指定したときだけ各フレームと次回開始までの間隔を対応付ける', () => {
        const { profile, frame } = harness(false)
        profile.api.start()
        frame(0)
        profile.begin(18)
        profile.end({ frameCpuMs: 42, simulationMs: 36, labelsMs: 1, armyMs: 3, renderSubmitMs: 2 })
        frame(68)
        expect(profile.api.stop({ frames: true }).frames).toMatchObject([
            { cpuMs: 3, nextFrameMs: 18 },
            { cpuMs: 42, simulationMs: 36, nextFrameMs: 50 },
            { cpuMs: 3, nextFrameMs: null },
        ])
        profile.api.start()
        frame(90)
        expect(profile.api.stop()).not.toHaveProperty('frames')
    })
    it('無効な計測を破棄し、結果が返った分だけミリ秒に直す', () => {
        const { profile, frame, gl } = harness(true)
        profile.api.start()
        frame(10)
        gl.getParameter.mockReturnValueOnce(true)
        frame(20); frame(30); frame(40); frame(50); frame(60)
        expect(profile.api.stop()).toMatchObject({ gpuMs: { median: 4.5, count: 1 } })
        expect(gl.deleteQuery).toHaveBeenCalledTimes(2)
    })
    it('隔フレームで更新する影の両方のフレームを計測に含める', () => {
        const { profile, frame, gl } = harness(true)
        profile.api.start()
        const sampled: number[] = []
        for (let i = 0; i < 16; i++) {
            frame(10 + i)
            if (gl.createQuery.mock.calls.length > sampled.length) sampled.push(i)
        }
        expect(sampled).toEqual([0, 5, 8, 13])
        expect(profile.api.stop()).toMatchObject({ gpuMeanMs: 4.5, gpuMs: { count: 4 } })
    })
    it('結果が届かない場合はキューの上限を守り、再計測時に解放する', () => {
        const { profile, frame, gl } = harness(true)
        gl.getQueryParameter.mockReturnValue(false)
        profile.api.start()
        for (let i = 1; i <= 100; i++) frame(i)
        expect(gl.createQuery).toHaveBeenCalledTimes(8)
        profile.api.start()
        expect(gl.deleteQuery).toHaveBeenCalledTimes(8)
        expect(profile.api.stop()).toMatchObject({ gpuMs: null, fps: null })
    })
})
