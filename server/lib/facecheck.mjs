// 报价截图反向校对海报原价。
// 背景:海报判色易错(尤其外圈看台),但黄牛报价表是表格、解析准,且常带「原价」列。
// 思路:聚合报价里各区出现的原价,和 event_tiers 比对;不一致/缺失时生成**采纳建议**,
// 人工确认后才写库(涉钱 human-in-loop,绝不静默自动改)。
// 注意:报价里的原价和 tiers 的 face 都是**当地币种**(THB/KRW…),可直接比。
import { normalizeSection, reliableFacePrice } from './normalize.mjs'

// 众数:出现次数最多的值;并列时取值较小的(保守,黄牛更可能把原价抄高)。
function mode(values) {
  const count = new Map()
  for (const v of values) count.set(v, (count.get(v) || 0) + 1)
  let best = null
  for (const [v, n] of count) {
    if (!best || n > best.n || (n === best.n && v < best.v)) best = { v, n }
  }
  return best
}

/**
 * compareFaces(listings, tiers) → 建议列表(与 tiers 一致的区不出现,无事不扰)。
 * listings: 带 face_price 的报价行(其余行忽略); tiers: event_tiers 行。
 * 返回 [{ section, quote_face, votes, total, tier_faces, kind, confident, multi_tier, evidence }]
 *  - kind: 'mismatch'(tiers 有该区但原价对不上) | 'missing'(tiers 里没有该区)
 *  - confident: ≥2 条报价同一个值才算建议;孤证仅展示(存疑)
 *  - multi_tier: 该区在 tiers 里有多档价(一区多价,如 VIP/普通同区)——不给一键采纳,提示人工核对
 */
export function compareFaces(listings, tiers) {
  const tierFaces = new Map() // section → [face…](可多档)
  for (const t of tiers || []) {
    const section = normalizeSection(t.section)
    if (section == null) continue
    if (!tierFaces.has(section)) tierFaces.set(section, [])
    if (t.face_price != null) tierFaces.get(section).push(Number(t.face_price))
  }

  const bySection = new Map()
  for (const l of listings || []) {
    const section = normalizeSection(l.section)
    const face = reliableFacePrice(l)
    if (face == null || section == null) continue
    if (!bySection.has(section)) bySection.set(section, [])
    bySection.get(section).push({ ...l, face_price: face })
  }

  const out = []
  for (const [section, ls] of bySection) {
    const m = mode(ls.map((l) => Number(l.face_price)))
    const faces = tierFaces.get(section)
    const hasTier = faces != null && faces.length > 0
    // 报价众数命中 tiers 任一档 → 一致,跳过
    if (hasTier && faces.includes(m.v)) continue
    out.push({
      section,
      quote_face: m.v,
      votes: m.n,               // 支持众数的报价条数
      total: ls.length,         // 该区带原价的报价总条数(votes < total 说明报价间也有分歧)
      tier_faces: hasTier ? faces : [],
      kind: hasTier ? 'mismatch' : 'missing',
      confident: m.n >= 2,
      multi_tier: hasTier && faces.length > 1,
      evidence: ls.map((l) => ({
        listing_id: l.id, upload_id: l.upload_id,
        face_price: Number(l.face_price),
        seller_label: l.seller_label ?? null,
        source_excerpt: l.source_excerpt ?? null,
        source_bbox: l.source_bbox ?? null,
      })),
    })
  }
  // 可信的排前面;同级按区名稳定排序
  out.sort((a, b) => (b.confident - a.confident) || String(a.section).localeCompare(String(b.section)))
  return out
}

/**
 * autoSeedFaces(listings, tiers) → 可**自动建立**的原价基准(标「待核对」)。
 * 只挑 tiers 里**还没有**的区(kind==='missing')且**≥2 条报价一致**(confident);
 * 孤证仍留给 compareFaces 的「存疑」建议、不自动写。绝不覆盖已存在的档。
 * 用在上传报价时(server/index.mjs /api/listings/confirm)。
 * 返回 [{ section, face_price, votes }]。
 */
export function autoSeedFaces(listings, tiers) {
  return compareFaces(listings, tiers)
    .filter((s) => s.kind === 'missing' && s.confident)
    .map((s) => ({ section: s.section, face_price: s.quote_face, votes: s.votes }))
}
