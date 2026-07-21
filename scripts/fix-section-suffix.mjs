// 一次性数据修正：把历史 listings 里 "A1区" 这类带中文量词后缀的分区代码归一成 "A1"。
//
// 背景：normalizeSection 原本只认纯字母数字代码，"A1区" 原样落库。而 attachFace 查
// event_tiers 是精确匹配 → 这些行查不到原价，加价倍数整列空掉；inferSectionType 也
// 认不出来 → section_type 为 null。fingerprint 含 section + section_type，所以一并重算，
// 否则同一个座位的历史行会和新上传的行分裂成两条时间序列。
//
// 用法：
//   node scripts/fix-section-suffix.mjs           # dry run，只打印
//   node scripts/fix-section-suffix.mjs --apply   # 真写库（先自动备份 data/ticket.db）
//
// 只改 section / section_type / fingerprint 三列，**不碰任何价格字段**。

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeSection, inferSectionType } from '../server/lib/normalize.mjs'
import { fingerprint } from '../server/lib/fingerprint.mjs'

const DB_PATH = path.resolve('data/ticket.db')
const APPLY = process.argv.includes('--apply')

const db = new DatabaseSync(DB_PATH)
const rows = db.prepare(
  "SELECT * FROM listings WHERE section LIKE '%区' OR section LIKE '%區'"
).all()

const plan = []
for (const r of rows) {
  const section = normalizeSection(r.section)
  if (!section || section === r.section) continue      // 中文区名（内场1区）不动
  const section_type = inferSectionType(section)
  const fp = fingerprint({ ...r, section, section_type })
  plan.push({ id: r.id, from: r.section, to: section, section_type, fp, price: r.price })
}

for (const p of plan) {
  console.log(`#${p.id}  ${p.from} → ${p.to}   类别 → ${p.section_type ?? 'null'}   （卖价 ¥${p.price} 不变）`)
}
console.log(`\n共 ${plan.length} 条`)

if (!APPLY) {
  console.log('\n这是 dry run，没写库。确认无误后加 --apply。')
  process.exit(0)
}

const backup = `${DB_PATH}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
fs.copyFileSync(DB_PATH, backup)
console.log(`\n已备份整库 → ${backup}`)

const upd = db.prepare('UPDATE listings SET section=?, section_type=?, fingerprint=? WHERE id=?')
db.exec('BEGIN')
try {
  for (const p of plan) upd.run(p.to, p.section_type, p.fp, p.id)
  db.exec('COMMIT')
  console.log(`已更新 ${plan.length} 条。`)
} catch (e) {
  db.exec('ROLLBACK')
  console.error('失败已回滚：', e.message)
  process.exit(1)
}
