// 排序引擎（核心）。纯函数，便于单测。
import { rowRankOf, readSeatCues } from './seatcues.mjs'

//
// 输入：
//   listings: 已归一化的挂单数组（含 price / section_type / section / row_from / row_to / status / 溯源字段）
//   { budget, tiers }
//     tiers 按数组顺序表达优先级：index 0 = 第1志愿，1 = 第2志愿 ...
//     每个 tier: { section_type?, section?, row_max? }  未填的维度表示"不限"。
//
// 逻辑：
//   1. 过滤：status=available 且 price 有值且 <= budget。
//   2. 打分：每条挂单匹配到的**最高优先级 tier**（index 最小者）。匹配不上任何 tier 的不进推荐。
//   3. 排序：**志愿优先级永远是第一关键字**（你说了想要哪个区，就先给你那个区）；
//      志愿之内怎么排由 mode 决定：
//        value（默认）= 售价低优先        —— 与历史行为完全一致，不改
//        front        = 排号靠前优先      —— 只按排号大小，**不认反贴**
//        stage        = 备注贴台线索优先（皇帝位/正对/贴台…），扣柱子遮挡；**此模式才认反贴**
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

// 优先级文案。原来叫「首选/其次/再次/第4选…」——「其次」「再次」到第 3 档就分不清谁前谁后了，
// 而许愿池是**任意长度**的有序列表。改成「第N志愿」：自带顺序、可无限延伸、中文语感里天然表达
// 「按顺序录取」，和这里的语义完全一致（优先满足高志愿，同志愿内挑最便宜）。
export function tierLabel(i) {
  return `第${i + 1}志愿`
}

// 三种排序模式。刻意做成**预设**而不是一堆权重滑块：
// 「为了前排不惜加价」和「性价比第一」是互相冲突的目标，只有用户知道当下要哪个；
// 让他调数值只会调不明白。
export const RANK_MODES = [
  { id: 'value', label: '💰 性价比优先', hint: '同一志愿里挑最便宜的' },
  { id: 'front', label: '🎯 前排优先', hint: '同一志愿里挑排号最靠前的（只看排号，不猜朝向）' },
  { id: 'stage', label: '🎤 贴舞台优先', hint: '优先备注写了皇帝位/正对/贴台的；此模式认「反贴」（排号大反而更近）' },
]
export const DEFAULT_RANK_MODE = 'value'

// 排不出名次的（字母排映射不出、压根没写排）统一沉到该模式的最后，
// 而不是当成第 0 排冲到榜首 —— 宁可让用户看不到，也不能给假的"最优"。
const UNKNOWN_ROW = Number.POSITIVE_INFINITY

function comparatorFor(mode) {
  if (mode === 'front') {
    // 只看排号大小，**不认反贴**：用户选「前排优先」就是要排号靠前。
    return (a, b) => {
      const ra = rowRankOf(a) ?? UNKNOWN_ROW
      const rb = rowRankOf(b) ?? UNKNOWN_ROW
      return ra - rb || a.price - b.price
    }
  }
  if (mode === 'stage') {
    return (a, b) => {
      const sa = readSeatCues(a.note).stageScore
      const sb = readSeatCues(b.note).stageScore
      if (sa !== sb) return sb - sa                    // 分高的在前
      // 「离舞台近」才是这个模式的目标 → 这里才认反贴（排号大 = 更近）
      const ra = rowRankOf(a, { reversed: true }) ?? UNKNOWN_ROW
      const rb = rowRankOf(b, { reversed: true }) ?? UNKNOWN_ROW
      return ra - rb || a.price - b.price              // 同分再看排、再看价
    }
  }
  return (a, b) => a.price - b.price                   // value：历史行为，一字不改
}

export function rankListings(listings, { budget = Infinity, tiers = [], mode = DEFAULT_RANK_MODE } = {}) {
  const withinBudget = []
  const overBudget = [] // 满足偏好但超预算 —— 用于"再等等/加预算"提示

  for (const l of listings) {
    if (l.status && l.status !== 'available') continue
    if (l.price == null) continue
    const ti = bestTierIndex(l, tiers)
    if (ti === -1) continue
    const cues = readSeatCues(l.note)
    const annotated = {
      ...l,
      matched_priority: ti + 1,
      matched_tier_label: tierLabel(ti),
      // 摊给前端展示：位置线索标签 + 是否反贴。用户要能一眼看出系统凭什么这么排。
      seat_labels: cues.labels,
      row_reversed: cues.rowReversed,
      _ti: ti,
    }
    if (l.price <= budget) withinBudget.push(annotated)
    else overBudget.push(annotated)
  }

  // 志愿永远压过模式：用户明确说了想要哪个区，不能因为"别的区位置更好"就越级。
  const within = comparatorFor(mode)
  const cmp = (a, b) => a._ti - b._ti || within(a, b)
  withinBudget.sort(cmp)
  overBudget.sort(cmp)

  const strip = ({ _ti, ...rest }) => rest
  return {
    top: withinBudget.length ? strip(withinBudget[0]) : null,
    ranked: withinBudget.map(strip),
    overBudget: overBudget.map(strip),
    mode,
    counts: {
      total: listings.length,
      matchedWithinBudget: withinBudget.length,
      matchedOverBudget: overBudget.length,
    },
  }
}
