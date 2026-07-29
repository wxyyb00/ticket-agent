// 排序引擎（核心）。纯函数，便于单测。
//
// 输入：
//   listings: 已归一化的挂单数组（含 price / section_type / section / row_from / row_to / status / 溯源字段）
//   { budget, tiers }
//     tiers 按数组顺序表达优先级：index 0 = 首选，1 = 其次，2 = 再次 ...
//     每个 tier: { section_type?, section?, row_max? }  未填的维度表示"不限"。
//
// 逻辑：
//   1. 过滤：status=available 且 price 有值且 <= budget。
//   2. 打分：每条挂单匹配到的**最高优先级 tier**（index 最小者）。匹配不上任何 tier 的不进推荐。
//   3. 排序：(匹配优先级 asc, 价格 asc) → 同一偏好层里最便宜的在最前 = 性价比最高。
//   4. Top1 即"最优位置"；每条都带回溯源字段，供前端点回原图/原文。

// 分区代码宽松相等：A2==a2、去空格。tier 未指定的维度视为通配。
function sameSection(a, b) {
  return String(a ?? '').trim().toUpperCase().replace(/\s+/g, '') ===
         String(b ?? '').trim().toUpperCase().replace(/\s+/g, '')
}

// 单个 tier 是否被某挂单满足。
export function matchTier(listing, tier) {
  const randomTier = listing.section_scope === 'face_tier_random'
  if (tier.section_type && listing.section_type !== tier.section_type) return false
  if (tier.section) {
    const sections = randomTier ? (listing.section_candidates || []) : [listing.section]
    if (!sections.some((section) => sameSection(section, tier.section))) return false
  }
  if (tier.row_max != null) {
    // "前 row_max 排"：用排名次估计筛。名次未知（字母排映射不出）则保守判为不满足。
    if (listing.row_rank == null) return false
    if (listing.row_rank > tier.row_max) return false
  }
  return true
}

// 给「按票面档随机」报价补候选区。只按同一活动已确认的 event_tiers + face_price
// 推导，不复制挂单、不虚构确定区；无匹配票面档时候选保持空数组，排名不会误命中。
export function attachTierCandidates(listings, eventTiers) {
  const byFace = new Map()
  for (const tier of eventTiers || []) {
    if (tier.face_price == null || !tier.section) continue
    const key = Number(tier.face_price)
    if (!byFace.has(key)) byFace.set(key, [])
    const sections = byFace.get(key)
    if (!sections.some((s) => sameSection(s, tier.section))) sections.push(tier.section)
  }
  return (listings || []).map((listing) => listing.section_scope === 'face_tier_random'
    ? { ...listing, section_candidates: byFace.get(Number(listing.face_price)) || [] }
    : listing)
}

// 返回挂单匹配到的最高优先级 tier 的下标；匹配不上返回 -1。
export function bestTierIndex(listing, tiers) {
  for (let i = 0; i < tiers.length; i++) {
    if (matchTier(listing, tiers[i])) return i
  }
  return -1
}

const TIER_LABELS = ['首选', '其次', '再次', '第4选', '第5选', '第6选']
export function tierLabel(i) {
  return TIER_LABELS[i] ?? `第${i + 1}选`
}

export function rankListings(listings, { budget = Infinity, tiers = [] } = {}) {
  const withinBudget = []
  const overBudget = [] // 满足偏好但超预算 —— 用于"再等等/加预算"提示

  for (const l of listings) {
    if (l.status && l.status !== 'available') continue
    if (l.price == null) continue
    const ti = bestTierIndex(l, tiers)
    if (ti === -1) continue
    const annotated = { ...l, matched_priority: ti + 1, matched_tier_label: tierLabel(ti), _ti: ti }
    if (l.price <= budget) withinBudget.push(annotated)
    else overBudget.push(annotated)
  }

  const byTierThenPrice = (a, b) => a._ti - b._ti || a.price - b.price
  withinBudget.sort(byTierThenPrice)
  overBudget.sort(byTierThenPrice)

  const strip = ({ _ti, ...rest }) => rest
  return {
    top: withinBudget.length ? strip(withinBudget[0]) : null,
    ranked: withinBudget.map(strip),
    overBudget: overBudget.map(strip),
    counts: {
      total: listings.length,
      matchedWithinBudget: withinBudget.length,
      matchedOverBudget: overBudget.length,
    },
  }
}
