// Generate output/troop-motion.html first. Use --falls to check the four
// lethal hit directions on flat ground from impact through the held pose.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const { chromium } = createRequire(import.meta.url)('playwright')
const falls = process.argv.includes('--falls')
const transitions = process.argv.includes('--transitions')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
    const page = await browser.newPage({ viewport: { width: 960, height: 650 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(new URL('../output/troop-motion.html', import.meta.url).href)
    await page.locator('#loading').waitFor({ state: 'detached', timeout: 90000 })
    await page.click('#play')
    const count = await page.evaluate(async ({ falls, transitions }) => {
        const el = (id) => document.getElementById(id)
        const select = (id, value) => {
            const field = el(id)
            field.value = value
            field.dispatchEvent(new Event('change'))
            if (field.value !== value) throw Error(id + ' could not select ' + value)
        }
        const options = (id) =>
            Array.from(el(id).options)
                .filter((option) => !option.disabled)
                .map((o) => o.value)
        let count = 0
        for (const owner of options('owner')) {
            select('owner', owner)
            for (const unit of options('unit')) {
                select('unit', unit)
                for (const mode of options('mode')) {
                    if (transitions && !['transition', 'hitFront', 'hitRear', 'block'].includes(mode)) continue
                    if (falls && !mode.startsWith('death')) continue
                    select('mode', mode)
                    for (const route of falls || transitions ? ['flat'] : options('route')) {
                        select('route', route)
                        for (const level of options('level')) {
                            select('level', level)
                            const times = transitions
                                ? mode === 'transition' ? [0.06, 0.12, 0.19, 0.3, 0.52, 0.72, 0.91, 0.98] : [0.31, 0.61]
                                : falls ? [0.06, 0.21, 0.30, 0.41, 0.8] : [0.55]
                            for (const t of times) {
                                el('progress').value = t
                                el('progress').dispatchEvent(new Event('input'))
                                await new Promise(requestAnimationFrame)
                                if (el('percent').value !== Math.round(t * 100) + '%')
                                    throw Error([owner, unit, mode, route, level, t].join(' / '))
                                count++
                            }
                        }
                    }
                }
            }
        }
        return count
    }, { falls, transitions })
    assert.deepEqual(errors, [])
    assert.equal(count, falls ? 1400 : transitions ? 880 : 7080)
    console.log('Verified motion samples:', count)
} finally {
    await browser.close()
}
