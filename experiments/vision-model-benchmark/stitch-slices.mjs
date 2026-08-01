// 分片并发解析 + 序列对齐拼接。用来回答：切图后效果能不能和整图一样好、快多少。
//
// ⚠️ 拼接**不能按内容去重**：真实报价表里存在合法的重复行
//    （同一区同一排同价的两张票是两条独立报价，去重会吞掉一条）。
//    所以这里用「上一片的**尾部**与下一片的**头部**做最长重叠匹配」来对齐，
//    只丢掉重叠区里确实重复的那一段，保留所有合法重复。
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'

const args = process.argv.slice(2)
const model = args[0]
const files = args.slice(1)
if (!model || !files.length) throw new Error('用法: stitch-slices <model> <slice...>')

process.env.PARSE_MODEL = model
const { parseListings } = await import('../../server/parse.mjs')

const toDataUrl = async (p) => {
  const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' }[extname(p).toLowerCase()]
  return 'data:' + mime + ';base64,' + (await readFile(p)).toString('base64')
}

// 一行的比较键：只用能稳定读出的字段，别把 source_excerpt 这种自由文本算进去
const keyOf = (r) => [r.show_date, r.section, r.row, r.seat_no, r.price, r.face_price].join('|')

// 找 a 的后缀与 b 的前缀的最长匹配长度（重叠区）
export function overlapLen(a, b, maxWindow = 12) {
  const A = a.map(keyOf), B = b.map(keyOf)
  for (let k = Math.min(maxWindow, A.length, B.length); k > 0; k--) {
    let ok = true
    for (let i = 0; i < k; i++) if (A[A.length - k + i] !== B[i]) { ok = false; break }
    if (ok) return k
  }
  return 0
}

export function stitch(chunks) {
  const out = []
  const cuts = []
  for (const rows of chunks) {
    if (!out.length) { out.push(...rows); continue }
    const k = overlapLen(out, rows)
    cuts.push(k)
    out.push(...rows.slice(k))
  }
  return { rows: out, overlaps: cuts }
}

const t0 = Date.now()
// 并发跑——这才是切图真正的收益：墙钟时间 ≈ 最慢的那片，而不是各片之和
const results = await Promise.all(files.map(async (f, i) => {
  const t = Date.now()
  const out = await parseListings({ imageDataUrl: await toDataUrl(f) })
  return { i, file: f, s: Math.round((Date.now() - t) / 1000), rows: out.listings || [], partial: out.partial, seller: out.seller_label }
}))
results.sort((a, b) => a.i - b.i)

for (const r of results) console.log(`  片${r.i + 1}: ${r.rows.length} 行, ${r.s}s, partial=${r.partial}, seller=${r.seller}`)
// 存下原始分片结果，便于离线迭代拼接算法而不必重复调模型
if (process.env.DUMP_TO) {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(process.env.DUMP_TO, JSON.stringify(results, null, 1))
  console.log('已存原始分片结果 →', process.env.DUMP_TO)
}
const { rows, overlaps } = stitch(results.map((r) => r.rows))
console.log(JSON.stringify({
  model,
  片数: files.length,
  各片行数: results.map((r) => r.rows.length),
  各片耗时s: results.map((r) => r.s),
  识别到的重叠行数: overlaps,
  拼接后总行数: rows.length,
  墙钟总耗时s: Math.round((Date.now() - t0) / 1000),
  任一片截断: results.some((r) => r.partial),
}, null, 1))
