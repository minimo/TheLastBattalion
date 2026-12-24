<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { Army, UnitType } from '~/types/game'
import { types } from '~/render/three/troopRig'
import {
  canAttack,
  canReady,
  createModelViewer,
  type ViewerLod,
  type ViewerMotion,
} from '~/render/three/modelViewer'

useHead({ title: 'ユニットのモデル確認 | THE LAST BATTALION' })

const NAMES: Record<Army, Record<UnitType, string>> = {
  player: {
    infantry: '重装剣盾兵', pikeman: '槍兵', archer: '弓兵', supply: '補給兵',
    engineer: '工兵', cavalry: '騎馬槍兵', scout: '騎馬偵察兵',
  },
  cpu: {
    infantry: 'オーク歩兵', pikeman: 'オーク槍兵', archer: 'ゴブリン弓兵', supply: 'ゴブリン補給兵',
    engineer: 'オーク工兵', cavalry: 'オオカミ騎兵', scout: 'オオカミ偵察兵',
  },
}
const MOTIONS: { value: ViewerMotion; label: string }[] = [
  { value: 'idle', label: '待機・警戒' },
  { value: 'tired', label: '疲労' },
  { value: 'ready', label: '構え' },
  { value: 'walk', label: '歩行' },
  { value: 'run', label: '走行' },
  { value: 'attack', label: '攻撃' },
  { value: 'close', label: '密集時の攻撃' },
  { value: 'build', label: '建設' },
  { value: 'demolish', label: '解体' },
  { value: 'deliver', label: '補給' },
  { value: 'block', label: '盾受け' },
  { value: 'hitLeft', label: '左から被弾' },
  { value: 'hit', label: '右から被弾' },
  { value: 'death', label: '戦死・正面から' },
  { value: 'deathRear', label: '戦死・背後から' },
  { value: 'deathLeft', label: '戦死・左から' },
  { value: 'deathRight', label: '戦死・右から' },
]
const LODS: { value: ViewerLod; label: string }[] = [
  { value: 'auto', label: '自動' },
  ...([0, 1, 2, 3, 4] as const).map((n) => ({ value: n, label: 'LOD ' + n })),
]
const SPEEDS = [0.1, 0.25, 0.5, 1, 2]

const canvas = ref<HTMLCanvasElement>()
const state = reactive({
  owner: 'player' as Army,
  type: 'infantry' as UnitType,
  motion: 'walk' as ViewerMotion,
  lod: 'auto' as ViewerLod,
  id: 1,
  aim: 0.19,
  playing: true,
  speed: 1,
})
const info = reactive({ progress: 0, cycle: 1, level: 0, triangles: 0, phase: '' })
const error = ref('')

function available(motion: ViewerMotion) {
  const { owner, type } = state
  switch (motion) {
    case 'attack': return canAttack(owner, type)
    case 'ready': return canReady(owner, type)
    case 'close': return type === 'pikeman' || type === 'infantry' || type === 'cavalry'
    case 'block': return type === 'pikeman' || type === 'infantry'
    case 'build':
    case 'demolish': return type === 'engineer'
    case 'deliver': return type === 'supply'
    default: return true
  }
}
const motions = computed(() => MOTIONS.filter(m => available(m.value)))
const isArcher = computed(() => state.type === 'archer')
const keyLabel = computed(() => {
  switch (state.motion) {
    case 'ready': return '構えた姿勢で止める'
    case 'attack': return isArcher.value ? '発射で止める' : '命中で止める'
    case 'close': return '命中で止める'
    case 'build':
    case 'demolish': return '打撃で止める'
    case 'deliver': return '受け渡しで止める'
    case 'block': return '盾受けで止める'
    case 'hitLeft':
    case 'hit': return '被弾で止める'
    case 'idle': return '警戒で止める'
    case 'tired': return '息を吐いて止める'
    case 'deathRear':
    case 'deathLeft':
    case 'deathRight':
    case 'death': return '倒れた姿勢で止める'
    default: return ''
  }
})

let viewer: ReturnType<typeof createModelViewer> | undefined
let raf = 0
let observer: ResizeObserver | undefined

function choose(owner: Army, type: UnitType) {
  state.owner = owner
  state.type = type
  if (!available(state.motion)) state.motion = 'idle'
}

watch(
  () => [state.owner, state.type, state.motion, state.lod, state.id, state.aim] as const,
  () => viewer?.update({
    owner: state.owner, type: state.type, motion: state.motion,
    lod: state.lod, id: Math.max(1, Math.floor(state.id) || 1), aim: state.aim,
  }),
)

function seek(event: Event) {
  state.playing = false
  viewer?.seek(Number((event.target as HTMLInputElement).value))
}
function step(direction: number) {
  state.playing = false
  viewer?.seek(info.progress + direction / 60 / info.cycle)
}
function seekFall(fraction: number) {
  state.playing = false
  viewer?.seekFall(fraction)
}
function seekKey() {
  state.playing = false
  viewer?.seekKey()
}
function onKey(event: KeyboardEvent) {
  if ((event.target as HTMLElement).closest('input, select')) return
  if (event.code === 'Space') { state.playing = !state.playing; event.preventDefault() }
  else if (event.code === 'ArrowRight') step(1)
  else if (event.code === 'ArrowLeft') step(-1)
}

onMounted(() => {
  try {
    viewer = createModelViewer(canvas.value!)
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
    return
  }
  viewer.resize()
  viewer.update({ ...state })
  viewer.frame(0.9)
  observer = new ResizeObserver(() => viewer?.resize())
  observer.observe(canvas.value!)
  window.addEventListener('keydown', onKey)
  let last = performance.now()
  const tick = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (state.playing) viewer!.advance(dt * state.speed)
    Object.assign(info, viewer!.render())
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  observer?.disconnect()
  window.removeEventListener('keydown', onKey)
  viewer?.dispose()
})
</script>

<template>
  <div class="viewer">
    <aside class="side">
      <h1><small>THE LAST BATTALION</small>ユニットのモデル確認</h1>
      <section v-for="owner in (['player', 'cpu'] as const)" :key="owner">
        <h2>{{ owner === 'player' ? '人間軍' : '魔王軍' }}</h2>
        <button
          v-for="type in types"
          :key="type"
          class="unit"
          :class="{ active: state.owner === owner && state.type === type }"
          @click="choose(owner, type)"
        >
          {{ NAMES[owner][type] }}
        </button>
      </section>
      <section>
        <h2>動作</h2>
        <div class="chips">
          <button
            v-for="m in motions"
            :key="m.value"
            :class="{ active: state.motion === m.value }"
            @click="state.motion = m.value"
          >
            {{ m.label }}
          </button>
        </div>
      </section>
      <section>
        <template v-if="state.motion.startsWith('death')">
          <h2>戦死のコマ確認</h2>
          <div class="chips">
            <button @click="seekFall(0.13)">被弾</button>
            <button @click="seekFall(0.45)">崩れ</button>
            <button @click="seekFall(0.60)">転倒</button>
            <button @click="seekFall(0.74)">着地</button>
          </div>
        </template>
        <h2>詳細度</h2>
        <div class="chips">
          <button
            v-for="l in LODS"
            :key="l.label"
            :class="{ active: state.lod === l.value }"
            @click="state.lod = l.value"
          >
            {{ l.label }}
          </button>
        </div>
        <p class="hint">自動ではカメラとの距離で切り替わります。</p>
      </section>
      <section>
        <h2>個体</h2>
        <label class="row">兵士ID
          <input v-model.number="state.id" type="number" min="1" step="1">
        </label>
        <p class="hint">IDごとに体格・配色・歩調が変わります。</p>
        <label v-if="isArcher" class="row">弓の仰角
          <input v-model.number="state.aim" type="range" min="0" max="1.57" step="0.01">
        </label>
      </section>
      <a class="back" href="/">ゲームに戻る</a>
    </aside>

    <main class="stage">
      <canvas ref="canvas" />
      <div class="overlay">
        <strong>{{ NAMES[state.owner][state.type] }}</strong>
        <span>表示中 LOD {{ info.level }}</span>
        <span>三角形 {{ info.triangles.toLocaleString() }}（影を含む）</span>
        <span>{{ info.phase }}</span>
      </div>
      <div class="views">
        <button @click="viewer?.frame(0)">正面</button>
        <button @click="viewer?.frame(0.9)">斜め</button>
        <button @click="viewer?.frame(Math.PI / 2)">側面</button>
        <button @click="viewer?.frame(Math.PI)">背面</button>
      </div>
      <p v-if="error" class="error">{{ error }}</p>
      <footer class="timeline">
        <button class="play" @click="state.playing = !state.playing">{{ state.playing ? '一時停止' : '再生' }}</button>
        <button title="1コマ戻す（←）" @click="step(-1)">◀</button>
        <button title="1コマ進める（→）" @click="step(1)">▶</button>
        <select v-model.number="state.speed" aria-label="再生速度">
          <option v-for="s in SPEEDS" :key="s" :value="s">{{ s }}倍</option>
        </select>
        <input
          type="range"
          min="0"
          max="0.9999"
          step="0.0001"
          :value="info.progress"
          aria-label="動作の進行度"
          @input="seek"
        >
        <output>{{ (info.progress * info.cycle).toFixed(2) }} / {{ info.cycle.toFixed(2) }} 秒</output>
        <button v-if="keyLabel" @click="seekKey">{{ keyLabel }}</button>
      </footer>
      <p class="help">ドラッグで回転　右ドラッグで移動　ホイールで拡大・縮小　Spaceで再生/停止　←→でコマ送り</p>
    </main>
  </div>
</template>

<style scoped>
.viewer {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  height: 100vh;
  background: #171d21;
  color: #f4f0e9;
  font: 14px system-ui, sans-serif;
}
.side {
  overflow-y: auto;
  padding: 18px 16px;
  border-right: 1px solid #2c363b;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
h1 { font: 600 18px serif; letter-spacing: .06em; margin: 0; }
h1 small { display: block; color: #d2ae73; font: 11px system-ui; letter-spacing: .16em; }
h2 { font-size: 12px; color: #c2cacc; margin: 0 0 6px; font-weight: 600; letter-spacing: .08em; }
section { display: flex; flex-direction: column; gap: 4px; }
button, select, input[type='number'] {
  border-radius: 5px;
  background: #283136;
  color: inherit;
  font: inherit;
  border: 1px solid #475358;
  padding: 6px 10px;
  cursor: pointer;
}
button:hover:not(:disabled), select:hover { border-color: #caa368; }
button:disabled { opacity: .35; cursor: default; }
button.active { background: #ebcc94; color: #201e1a; border-color: #ebcc94; font-weight: 650; }
.unit { text-align: left; }
.chips { display: flex; flex-wrap: wrap; gap: 4px; }
.row { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; }
.row input[type='number'] { width: 90px; cursor: text; }
.row input[type='range'] { flex: 1; accent-color: #dfba79; }
.hint { margin: 2px 0 0; font-size: 11px; color: #8e9a9e; }
.back { margin-top: auto; color: #d2ae73; font-size: 13px; }
.stage { position: relative; display: grid; grid-template-rows: minmax(0, 1fr) auto auto; min-width: 0; }
canvas { width: 100%; height: 100%; display: block; cursor: grab; }
.overlay {
  position: absolute; top: 12px; left: 14px;
  display: flex; flex-direction: column; gap: 2px;
  background: rgba(23, 29, 33, .72); padding: 8px 12px; border-radius: 6px;
  font-size: 12px; font-variant-numeric: tabular-nums; pointer-events: none;
}
.overlay strong { font-size: 15px; }
.views { position: absolute; top: 12px; right: 14px; display: flex; gap: 4px; }
.error { position: absolute; inset: 40% 0 auto; text-align: center; color: #f08c7a; }
.timeline { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid #2c363b; }
.timeline input { flex: 1; accent-color: #dfba79; min-width: 100px; }
.timeline output { min-width: 110px; font-variant-numeric: tabular-nums; font-size: 13px; }
.play { background: #ebcc94; color: #201e1a; font-weight: 650; min-width: 86px; }
.help { margin: 0; padding: 0 16px 10px; font-size: 11px; color: #8e9a9e; }
</style>
