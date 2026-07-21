// 造一场**完全虚构**的演示演唱会:艺人/卖家/价格全是编的,不含任何真实数据。
// 用途:①新用户没配 API Key 也能立刻体验比价/追踪/溯源全流程;②README 截图素材。
//
//   node scripts/seed-demo.mjs          # 建演示场(已存在则先删旧的重建)
//   node scripts/seed-demo.mjs --clean  # 只删演示场
//
// 全部走文本上传(raw_text)路径,不需要 LLM;数据形状和真实解析入库完全一致
// (normalizeListing → fingerprint → captured_at 取报价日期)。
import db from '../server/db.mjs'
import { normalizeListing, positionKey } from '../server/lib/normalize.mjs'
import { fingerprint } from '../server/lib/fingerprint.mjs'
import { deleteEventCascade } from '../server/lib/deleteEvent.mjs'

const ARTIST = 'STARLIT（演示数据）'

// ── 清理旧演示场 ──
const olds = db.prepare('SELECT id FROM events WHERE artist=?').all(ARTIST)
for (const o of olds) {
  deleteEventCascade(db, o.id)
  console.log(`已删除旧演示场 event ${o.id}`)
}
if (process.argv.includes('--clean')) {
  console.log(olds.length ? '清理完成。' : '没有演示场,无需清理。')
  process.exit(0)
}

// ── 建场 ──
const ev = db.prepare(`INSERT INTO events (artist, tour_name, city, venue, show_dates, face_currency, face_fx_to_cny)
  VALUES (?,?,?,?,?,?,?)`).run(ARTIST, 'STARLIT WORLD TOUR <LUMEN>', '曼谷', 'Impact Arena', '8.21,8.22', 'THB', 0.21)
const eid = Number(ev.lastInsertRowid)

// ── 原价基准(模拟海报解析结果)。C1 故意写错(4500,报价里会两次出现 5500)→ 演示「报价截图校对」──
const tiers = [
  ['VIP', '内场', 'SM', 9800], [null, '内场', 'A1', 7900], [null, '内场', 'A2', 7900],
  [null, '内场', 'B1', 6500], [null, '内场', 'B2', 6500], [null, '内场', 'C1', 4500], [null, '内场', 'C2', 5500],
]
const insTier = db.prepare(`INSERT INTO event_tiers (event_id, tier_name, section_type, section, face_price, currency, source_excerpt)
  VALUES (?,?,?,?,?,?,?)`)
for (const [name, type, sec, face] of tiers) insTier.run(eid, name, type, sec, face, 'THB', '演示海报图例')

// ── 三张虚构的黄牛表,各自跨几个报价日期 ──
// 每个上传 = 一张「表」某天的快照;rows 里是那天表上的座位。
const SELLERS = {
  pink: '甜甜代购（演示·粉表）',
  blue: '泰热心票务（演示·蓝表）',
  orange: '闪电小哥（演示·橙表）',
}
const uploads = [
  // 追踪演示核心:8.22 B2 BG排 —— 蓝表 24000→14000 跳水但没到底;粉表 7/15 报 12500 后不再更新。
  // carry-forward 语义下 7/20 的「当前可买最低」应是粉表 3 天前的 12500,不是蓝表当天的 14000。
  { seller: SELLERS.blue, date: '2026-07-10', rows: [
    { show_date: '8.22', section: 'B2', row: 'BG', quantity: 2, price: 24000, face_price: 6500, note: '连坐' },
    { show_date: '8.22', section: 'A1', row: 'C', quantity: 1, price: 15800, face_price: 7900 },
    { show_date: '8.21', section: 'SM', row: '2', quantity: 1, price: 32000, face_price: 9800, note: '皇帝位' },
  ] },
  { seller: SELLERS.blue, date: '2026-07-15', rows: [
    { show_date: '8.22', section: 'B2', row: 'BG', quantity: 2, price: 18000, face_price: 6500, note: '连坐' },
    { show_date: '8.22', section: 'A1', row: 'C', quantity: 1, price: 15800, face_price: 7900 },
    { show_date: '8.21', section: 'SM', row: '2', price: 'sold' },
  ] },
  { seller: SELLERS.blue, date: '2026-07-20', rows: [
    { show_date: '8.22', section: 'B2', row: 'BG', quantity: 2, price: 14000, face_price: 6500, note: '连坐' },
    { show_date: '8.22', section: 'A1', row: 'C', quantity: 1, price: 13800, face_price: 7900 },
  ] },
  { seller: SELLERS.pink, date: '2026-07-15', rows: [
    { show_date: '8.22', section: 'B2', row: 'BG', quantity: 2, price: 12500, note: '连坐 反贴' },
    { show_date: '8.22', section: 'C1', row: 'F', quantity: 1, price: 8800, face_price: 5500 },
    { show_date: '8.21', section: 'A2', row: 'AH', quantity: 2, price: 16800, face_price: 7900, note: '贴台' },
  ] },
  { seller: SELLERS.orange, date: '2026-07-18', rows: [
    { show_date: '8.22', section: 'C1', row: 'D', quantity: 2, price: 9200, face_price: 5500 },
    { show_date: '8.22', section: 'C2', row: 'B', quantity: 1, price: 9900, face_price: 5500 },
    { show_date: '8.21', section: 'A2', row: 'AJ', quantity: 1, price: 15500, face_price: 7900 },
    { show_date: '8.22', section: 'B1', row: 'A', quantity: 2, price: 17000, face_price: 6500, note: '第一排' },
  ] },
]

const insUp = db.prepare(`INSERT INTO uploads (event_id, source_type, raw_text, seller_label, quote_date)
  VALUES (?, 'text', ?, ?, ?)`)
const insL = db.prepare(`INSERT INTO listings
  (upload_id, event_id, seller_label, show_date, section_type, section, row_label, row_rank,
   seat_no, quantity, price, face_price, currency, status, note,
   source_excerpt, source_bbox, source_locator, fingerprint, captured_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)

let nL = 0
for (const u of uploads) {
  const rawLines = u.rows.map((r) =>
    `${r.show_date} ${r.section} ${r.row}排${r.quantity ? ` ${r.quantity}张` : ''}${r.face_price ? ` 票面${r.face_price}` : ''} ${r.price === 'sold' ? '已出' : `¥${r.price}`}${r.note ? ` ${r.note}` : ''}`)
  const up = insUp.run(eid, `【${u.seller}】${u.date} 报价\n` + rawLines.join('\n'), u.seller, u.date)
  const upId = Number(up.lastInsertRowid)
  u.rows.forEach((r, i) => {
    const n = normalizeListing({ ...r, row_label: r.row, seller_label: u.seller, source_excerpt: rawLines[i], source_locator: `line:${i + 2}` })
    insL.run(upId, eid, n.seller_label, n.show_date, n.section_type, n.section, n.row_label, n.row_rank,
      n.seat_no, n.quantity, n.price, n.face_price, n.currency, n.status, n.note,
      n.source_excerpt, n.source_bbox, n.source_locator, fingerprint(n), `${u.date} 12:00:00`)
    nL++
  })
}

// ── 预关注两个位置,追踪页开箱即有内容 ──
const watch = db.prepare('INSERT OR IGNORE INTO watchlist (event_id, position_key) VALUES (?,?)')
watch.run(eid, positionKey({ show_date: '8.22', section: 'B2', row_label: 'BG' }))
watch.run(eid, positionKey({ show_date: '8.21', section: 'A2', row_label: 'AH' }))

console.log(`✓ 演示场已就绪:event ${eid}「${ARTIST}」· ${tiers.length} 档原价 · ${uploads.length} 次上传 · ${nL} 条报价`)
console.log('  打开应用选中它即可体验;不想要了跑 node scripts/seed-demo.mjs --clean')
