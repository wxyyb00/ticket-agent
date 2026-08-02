// 离线调拼接算法：读 stitch-slices 存下的原始分片结果，不再调模型。
// 用法: node tune-stitch.mjs /tmp/slices-raw.json [期望总行数]
import { readFile } from 'node:fs/promises'

const [path, expectStr] = process.argv.slice(2)
const expect = Number(expectStr) || null
const chunks = JSON.parse(await readFile(path, 'utf8')).map((r) => r.rows)

// 严格键：完全按字段比。分片间字段切分不一致时会全部失配。
const strictKey = (r) => [r.show_date, r.section, r.row, r.seat_no, r.price, r.face_price].join('|')

// 模糊键：把 section+row 合起来去掉空白，只保留中文/数字/X。
// 理由（实测）：同一行在不同片里 section/row 的**切分点不同**
//   片1: section="잉 区域", row="2 排 1X"
//   片2: section="임 区域 2", row="排 1X"
// 且韩文区名 OCR 有出入(잉/임)。合并+剥掉韩文后两者都变成 "区域2排1X"，就能对上。
// 韩文只在**对齐**时忽略，最终保留的行仍是模型原样输出，不损失信息。
const fuzzyKey = (r) => [
  r.show_date,
  r.price,
  String((r.section || '') + (r.row || '')).replace(/\s+/g, '').replace(/[^一-龥0-9X]/gu, ''),
].join('|')

function overlapLen(a, b, keyFn, maxWindow = 16) {
  const A = a.map(keyFn), B = b.map(keyFn)
  for (let k = Math.min(maxWindow, A.length, B.length); k > 0; k--) {
    let ok = true
    for (let i = 0; i < k; i++) if (A[A.length - k + i] !== B[i]) { ok = false; break }
    if (ok) return k
  }
  return 0
}

function stitch(chunks, keyFn) {
  const out = []
  const cuts = []
  for (const rows of chunks) {
    if (!out.length) { out.push(...rows); continue }
    const k = overlapLen(out, rows, keyFn)
    cuts.push(k)
    out.push(...rows.slice(k))
  }
  return { total: out.length, cuts }
}

const raw = chunks.reduce((n, c) => n + c.length, 0)
for (const [name, fn] of [['严格键', strictKey], ['模糊键', fuzzyKey]]) {
  const { total, cuts } = stitch(chunks, fn)
  const diff = expect ? ` (期望 ${expect}, 差 ${total - expect > 0 ? '+' : ''}${total - expect})` : ''
  console.log(`${name}: 各片合计 ${raw} → 识别重叠 [${cuts.join(', ')}] → 拼接后 ${total}${diff}`)
}
