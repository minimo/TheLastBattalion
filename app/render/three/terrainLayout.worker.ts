import { createTerrainLayout } from './terrainLayout'

// メイン側には三角形の索引の所有権を渡す。標高や戦闘の状態は送らない。
self.onmessage = ({ data }: MessageEvent<number>) => {
    const layout = createTerrainLayout(data)
    const transfer = layout.chunks.flatMap(({ fine, coarse }) => [fine.buffer, coarse.buffer])
    self.postMessage(layout, { transfer })
}
