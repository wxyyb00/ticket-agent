// 重新生成 README 用的 5 张截图（docs/screenshots/）。
//
// 为什么要脚本化：上一版截图是手工截的、没留工具，UI 改过之后就整体过期了
// （首页那张 rank.png 里还是早就删掉的「首选/其次/再次」标签）。做成脚本，
// 以后 UI 一改重跑一次就行。
//
//   npm run demo            # 先造演示数据（必须，见下）
//   node scripts/screenshots.mjs
//   npm run demo:clean      # 截完清掉
//
// ⚠️ **只能用演示数据截**。真实卖家名/价格/演唱会不能进公开仓库，
// 脚本会自检当前选中的场次是不是演示场，不是就直接退出。
//
// 依赖 puppeteer-core + 本机已下载的 chrome（~/.cache/puppeteer）。
// 故意不写进 package.json：这是维护者偶尔跑一次的工具，不该让每个 clone 的人都装一遍。
//   npm i --no-save puppeteer-core
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import puppeteer from 'puppeteer-core'

const BASE = process.env.SHOT_BASE_URL || 'http://localhost:5174'
const OUT = path.join(process.cwd(), 'docs/screenshots')
const DEMO_MARK = 'STARLIT'        // 演示场的艺人名（scripts/seed-demo.mjs 里定义）

function findChrome() {
  const root = path.join(os.homedir(), '.cache/puppeteer/chrome')
  const versions = fs.readdirSync(root).sort().reverse()
  for (const v of versions) {
    const p = path.join(root, v, 'chrome-linux64/chrome')
    if (fs.existsSync(p)) return p
  }
  throw new Error('找不到 chrome，先跑 npx puppeteer browsers install chrome')
}

// React 受控组件不认直接赋 .value，得走原生 setter 再派发 change，否则状态不更新。
const setReactValue = (el, value, proto) => {
  const setter = Object.getOwnPropertyDescriptor(proto.prototype, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 登录 + 选中演示场。⚠️ 改 isMobile 时 puppeteer 会**重新加载页面**，
// 应用回到默认标签页 —— 手机端那张一度截成了「上传报价」。所以这步要能重复调用。
async function enterDemo(page) {
  if (await page.$('input[type=password]')) {
    const pass = process.env.APP_PASSCODE
    if (!pass) throw new Error('后端启用了口令网关，但 .env 里没有 APP_PASSCODE')
    await page.type('input[type=password]', pass)
    await page.keyboard.press('Enter')
    await page.waitForSelector('.topbar', { timeout: 15000 })
    await sleep(1200)
  }
  const picked = await page.evaluate((mark) => {
    const sel = document.querySelector('select.picker')
    const opt = [...sel.options].find((o) => o.textContent.includes(mark))
    if (!opt) return null
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
    setter.call(sel, opt.value)
    sel.dispatchEvent(new Event('change', { bubbles: true }))
    return opt.textContent
  }, DEMO_MARK)
  if (!picked) throw new Error(`没找到演示场（艺人名含「${DEMO_MARK}」）。先跑 npm run demo`)
  await sleep(1500)
  return picked
}

async function clickText(page, selector, text) {
  const ok = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.trim().includes(t))
    if (!el) return false
    el.click()
    return true
  }, selector, text)
  if (!ok) throw new Error(`点不到「${text}」（${selector}）`)
  await sleep(700)
}

async function shoot(page, name) {
  fs.mkdirSync(OUT, { recursive: true })
  const file = path.join(OUT, name)
  await page.screenshot({ path: file })
  console.log(`  ✓ ${name}  ${Math.round(fs.statSync(file).size / 1024)}KB`)
}

const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--no-sandbox', '--font-render-hinting=none', '--force-color-profile=srgb'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await page.goto(BASE, { waitUntil: 'networkidle2' })

  // 口令网关 + 选中演示场（确认真的是演示场，防止把真实数据截进公开仓库）
  console.log(`使用场次：${await enterDemo(page)}`)

  // ── ① 概览（含报价截图校对建议）──
  await clickText(page, '.tab', '概览')
  await sleep(1500)
  await shoot(page, 'info-facecheck.png')

  // ── ② 上传报价 ──
  await clickText(page, '.tab', '上传报价')
  await sleep(1500)
  await shoot(page, 'upload.png')

  // ── ③ 找位置（首页大图）：填许愿池 + 预算 → 出榜单 ──
  await clickText(page, '.tab', '找位置')
  await sleep(1200)
  for (const sec of ['B2', 'A1', 'C1']) {
    const added = await page.evaluate((s) => {
      const sel = [...document.querySelectorAll('select.inp')]
        .find((e) => [...e.options].some((o) => o.textContent.includes('选一个区加进池子')))
      const opt = sel && [...sel.options].find((o) => o.textContent.trim() === s)
      if (!opt) return false
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set
      setter.call(sel, opt.value)
      sel.dispatchEvent(new Event('change', { bubbles: true }))
      return true
    }, sec)
    console.log(`  许愿池 +${sec}: ${added ? 'ok' : '该区不在选项里，跳过'}`)
    await sleep(500)
  }
  await page.evaluate(() => {
    const inp = document.querySelector('input[type=number]')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '20000')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await sleep(400)
  await clickText(page, 'button', '找最优位置')
  await sleep(2500)
  // 这是 README 的首页大图：默认 900 高会把「完整榜单」整个截在折线以下，
  // 只剩一个空表头。加高视口让许愿池 + 冠军卡 + 前几行结果同框。
  await page.setViewport({ width: 1440, height: 1200, deviceScaleFactor: 2 })
  await sleep(1200)
  await shoot(page, 'rank.png')
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 })
  await sleep(800)

  // ── ④ 价格追踪（演示数据已预关注两个位置）──
  await clickText(page, '.tab', '价格追踪')
  await sleep(2500)
  await shoot(page, 'track.png')

  // ── ⑤ 手机端追踪。⚠️ 改 isMobile 会触发重新加载，必须重新登录+选场+切页 ──
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true })
  await page.reload({ waitUntil: 'networkidle2' })
  await enterDemo(page)
  await clickText(page, '.tab', '价格追踪')
  await sleep(2500)
  const onTrack = await page.evaluate(() =>
    document.querySelector('.tab.active')?.textContent.trim())
  if (onTrack !== '价格追踪') throw new Error(`手机端没停在追踪页，当前是「${onTrack}」`)
  await shoot(page, 'mobile-track.png')

  console.log('\n全部完成 →', OUT)
} finally {
  await browser.close()
}
