<script setup lang="ts">
import { QUALITY, QUALITY_LEVELS } from '~/render/performance/quality'
import { useGraphicsStore } from '~/stores/graphics'

defineProps<{ parchment?: boolean }>()
const graphics = useGraphicsStore()
</script>

<template>
  <div class="quality-row" :class="{ parchment }" role="radiogroup" aria-label="画質">
    <span class="caption">画質</span>
    <div class="choices">
      <label v-for="level in QUALITY_LEVELS" :key="level">
        <input type="radio" name="render-quality" :value="level" :checked="graphics.quality === level"
          @change="graphics.select(level)">
        <span>{{ QUALITY[level].label }}</span>
      </label>
    </div>
  </div>
</template>

<style scoped>
.quality-row { display: flex; align-items: center; justify-content: center; gap: 14px; font-size: 12px; color: #dfc590; padding-top: 10px; margin-top: 12px; border-top: 1px solid #c49b5959; }
.caption { flex: none; letter-spacing: .12em; }
.choices { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: min(80%, 272px); background: #160d0940; border: 1px solid #af8b5670; border-radius: 3px; }
label { position: relative; cursor: pointer; }
label + label { border-left: 1px solid #af8b5659; }
input { position: absolute; width: 1px; height: 1px; opacity: 0; }
label span { display: flex; align-items: center; justify-content: center; min-height: 32px; letter-spacing: .08em; }
label:hover span { background: #b48a4533; }
input:checked + span { color: #fff0cb; background: #986a316b; box-shadow: inset 0 0 0 1px #dab56e, inset 0 -3px #dab56e; }
input:focus-visible + span { outline: 2px solid currentColor; outline-offset: 2px; }
.parchment { color: #59432e; justify-content: space-between; margin: 0; padding: 10px 0; border-color: #af8b5659; }
.parchment .choices { background: #af8b561a; border-color: #9e754d99; }
.parchment input:checked + span { background: #604121; box-shadow: inset 0 -2px #bd8d48; }
.parchment input:focus-visible + span { outline-color: #59432e; }
@media (max-height: 650px) {
  .quality-row:not(.parchment) { margin-top: 6px; padding-top: 5px; }
  label span { min-height: 28px; }
}
</style>
