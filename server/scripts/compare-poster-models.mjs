// 海报解析多模型对比：把真实海报跑过一批百炼视觉模型，打印各自 legend/tiers/耗时/报错。
// 用法：node server/scripts/compare-poster-models.mjs [海报路径]
// 模型不存在/404 会跳过，不中断。据结果选最优 POSTER_MODEL 写进 .env。
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { parsePoster } from '../parse.mjs'

const POSTER = process.argv[2] || path.join(process.cwd(), 'ticket_data/微信图片_20260718140822_306_612.jpg')

// 候选（百炼 model id，不带 bailian/ 前缀；parsePoster 内会加 bailian/ 路由）。
// 可用环境变量 MODELS="a,b,c" 覆盖，试其它模型。
const DEFAULT = [
  'qwen-vl-max',
  'qwen-vl-max-latest',
  'qwen-vl-plus',
  'qwen2.5-vl-72b-instruct',
  'qwen2.5-vl-32b-instruct',
  'qwen3-vl-plus',
]
const CANDIDATES = (process.env.MODELS ? process.env.MODELS.split(',') : DEFAULT).map((s) => s.trim()).filter(Boolean)

// 参照答案 = 数据库里**用户已确认为正确**的该场 event_tiers（section→原价）。
// 用 EVENT_ID 指定场次(默认 1=PPW)，从本地 API 拉取；拉不到则退回内置内场小表。
const FALLBACK = { A1: 6500, A2: 7900, A3: 7900, A4: 6500, B1: 6000, B3: 6000, C2: 6500, SG: 5000, SH: 5000, SI: 5000 }
async function loadTruth() {
  const id = process.env.EVENT_ID || '1'
  try {
    const r = await fetch(`http://localhost:${process.env.PORT || 8788}/api/event-tiers?event_id=${id}`)
    const ts = await r.json()
    const m = {}
    for (const t of ts) { const s = String(t.section || '').toUpperCase(); if (s && t.face_price != null) m[s] = t.face_price }
    if (Object.keys(m).length) { console.log(`真值来自 event ${id} 的已确认 tiers（${Object.keys(m).length} 区）\n`); return m }
  } catch { /* fall through */ }
  console.log('（未取到 DB 真值，用内置内场小表）\n'); return FALLBACK
}

function scoreTiers(tiers, TRUTH) {
  let hit = 0, covered = 0
  const total = Object.keys(TRUTH).length
  const bySec = new Map()
  for (const t of tiers) if (t.section && t.face_price != null && !bySec.has(String(t.section).toUpperCase())) bySec.set(String(t.section).toUpperCase(), t.face_price)
  for (const [sec, price] of Object.entries(TRUTH)) { if (bySec.has(sec)) covered++; if (bySec.get(sec) === price) hit++ }
  return { hit, checked: total, covered }
}

async function run() {
  if (!fs.existsSync(POSTER)) { console.error('找不到海报：', POSTER); process.exit(1) }
  const dataUrl = 'data:image/jpeg;base64,' + fs.readFileSync(POSTER).toString('base64')
  const TRUTH = await loadTruth()
  console.log('海报：', POSTER, '\n候选模型：', CANDIDATES.join(', '), '\n')

  const results = []
  for (const m of CANDIDATES) {
    const model = 'bailian/' + m
    process.stdout.write(`▶ ${m} … `)
    const t0 = Date.now()
    try {
      const { legend, price_tiers } = await parsePoster({ imageDataUrls: [dataUrl], model })
      const ms = Date.now() - t0
      const { hit, checked, covered } = scoreTiers(price_tiers, TRUTH)
      results.push({ m, ok: true, ms, tiers: price_tiers.length, legend: legend.length, hit, checked, covered })
      console.log(`✓ ${ms}ms · legend ${legend.length} · tiers ${price_tiers.length} · 对 ${hit}/${checked}(覆盖 ${covered})`)
    } catch (e) {
      const ms = Date.now() - t0
      results.push({ m, ok: false, ms, err: e.message })
      console.log(`✗ ${ms}ms · ${String(e.message).slice(0, 140)}`)
    }
  }

  console.log('\n=== 汇总（对/总区数，越高越好）===')
  results.filter((r) => r.ok).sort((a, b) => b.hit - a.hit || a.ms - b.ms)
    .forEach((r) => console.log(`  ${r.m.padEnd(26)} 对 ${r.hit}/${r.checked} · 覆盖 ${r.covered} · tiers ${r.tiers} · ${r.ms}ms`))
  const failed = results.filter((r) => !r.ok)
  if (failed.length) console.log('  跳过/失败：', failed.map((r) => `${r.m}(${String(r.err).slice(0, 40)})`).join('; '))
}

run()
