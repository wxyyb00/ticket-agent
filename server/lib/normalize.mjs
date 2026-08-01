// 座位归一化：把五花八门的原始写法拍平成可比较的结构化字段。
// 全部纯函数，便于单测。真实数据来自泰国场馆（分区代码 A2/B2/SM、字母排 AH/BG），
// 也兼容通用中文写法（内场1区/前5排）。

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }

export function toNumber(raw) {
  if (raw == null) return null
  const s = String(raw).trim()
  if (s === '') return null
  if (/^\d+$/.test(s)) return Number(s)
  const m = s.match(/[零一二两三四五六七八九十]+/)
  if (!m) return null
  const t = m[0]
  if (!t.includes('十')) {
    if (t.length === 1) return CN_NUM[t] ?? null
    return [...t].reduce((acc, c) => acc * 10 + (CN_NUM[c] ?? 0), 0)
  }
  const [a, b] = t.split('十')
  const tens = a === '' ? 1 : CN_NUM[a] ?? 0
  const ones = b === '' ? 0 : CN_NUM[b] ?? 0
  return tens * 10 + ones
}

// 分区代码保持原样（大写去空格）：A2 / B2 / SM / R / 内场1区 等。
export function normalizeSection(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '')
  if (s === '') return null
  // 纯字母数字代码 → 统一大写（纯数字区号也算代码，如 202）。
  if (/^(?:[A-Za-z]+\d*|\d+)$/.test(s)) return s.toUpperCase()
  // 区代码的中文量词后缀 → 剥掉："A1区"/"A1區" → "A1"。
  // 模型对同一个区会时而写 "A1" 时而写 "A1区"（同一场 PPW 里两种写法并存），
  // 而 attachFace 查 event_tiers 是**精确匹配**，带后缀的那些查不到原价 → 加价倍数整列空掉。
  // 只在剥掉后仍是纯代码时才剥，"内场1区"/"山顶区" 这类本身就是中文区名的保持原样。
  const bare = s.match(/^((?:[A-Za-z]+\d*|\d+))\s*[区區]$/)
  if (bare) return bare[1].toUpperCase()
  return s
}

export const SECTION_SCOPE_EXACT = 'exact'
export const SECTION_SCOPE_FACE_TIER_RANDOM = 'face_tier_random'

// 报价表的「区域 N/A / 随机」不是缺数据，而是该票面档覆盖的所有区随机出票。
// 只认明确白名单，避免把普通的空 section 擅自解释成随机档。
export function isRandomSection(raw) {
  const s = String(raw ?? '').trim().replace(/\s+/g, '').toUpperCase()
  return /^(?:N\/?A|RANDOM|随机|任意区|随机区)$/.test(s)
}

// ── 复合 section 拆分 ──────────────────────────────────────────────
// 模型经常把一个票种覆盖的多个区塞进一个 section 字段（加了 tier_name 之后尤其明显，
// 因为输出单位从"一个区"变成了"一个票种"）。实测两个模型都会：
//   qwen-vl-max   → "F1,F3,F4,...,F20"      （逗号枚举）
//   qwen3-vl-plus → "F1-F8, F10-F15, F17-F20"（范围写法）
// prompt 只能"请模型配合"，这里是"模型不配合也不会脏"的兜底。落库前必须过这个函数。
const RANGE_LIMIT = 300   // 单个范围最多展开多少个，防 "1-99999" 把库撑爆

// 把 "F1-F8" / "T01-T17" / "101-114" 展开成数组；不是范围则返回 null。
// 保留零填充宽度（T01 而非 T1）。前缀必须两端一致，否则不认。
function expandRange(token) {
  const m = String(token).match(/^([A-Za-z]*)(\d+)\s*[-~–—]\s*([A-Za-z]*)(\d+)$/)
  if (!m) return null
  const [, p1, n1, p2, n2] = m
  if (p2 && p1.toUpperCase() !== p2.toUpperCase()) return null   // A1-B5 这种跨前缀不猜
  const start = Number(n1), end = Number(n2)
  if (!(end > start) || end - start > RANGE_LIMIT) return null
  const width = n1.length      // "01" → 补零到 2 位
  const out = []
  for (let i = start; i <= end; i++) out.push(p1.toUpperCase() + String(i).padStart(width, '0'))
  return out
}

// 一个 section 字段 → 多个区代码。单个区照常返回单元素数组（向后兼容）。
export function splitSections(raw) {
  let s = String(raw ?? '').trim()
  if (!s) return []
  s = s.replace(/[（(][^）)]*[）)]/g, ' ')   // 去掉 "(marked with pink lines)" 这类说明
  // 显式分隔符切分；空白也当分隔符（区代码里本来就不该有空格）
  const parts = s.split(/[,，、/;；|+&\s]+/).map((x) => x.trim()).filter(Boolean)
  const out = []
  for (const part of parts) {
    const expanded = expandRange(part)
    if (expanded) { out.push(...expanded); continue }
    const one = normalizeSection(part)
    if (one) out.push(one)
  }
  return [...new Set(out)]   // 去重，保持出现顺序
}

// 由分区代码粗略推断区域类别（可空，仅用于展示/粗筛）。此规则贴合 IMPACT ARENA 命名。
export function inferSectionType(section) {
  const s = String(section ?? '').trim().toUpperCase()
  if (s === '') return null
  if (/^(FF|HH|FOH)$/.test(s)) return '内场'
  if (/^[ABC]\d+$/.test(s)) return '内场'          // A1-A4 / B1-B3 / C1-C3
  if (/^S[A-Z]$/.test(s)) return '看台'            // SB..SN / SG-SI
  if (/^[A-Z]$/.test(s)) return '三层'             // 外圈单字母 C..S
  if (/内场/.test(s)) return '内场'
  if (/看台|楼[上座]/.test(s)) return '看台'
  if (/山顶|顶层/.test(s)) return '山顶'
  return null
}

// 排名次估计：数字→自身；单字母 A→1…Z→26；双字母 base-26（AA→27, AH→34…）；
// 排号 → 名次（越小越靠前）。给不出→null（仍保留原始 row_label 展示）。
//
// 字母排就是**表格列号那套**（维护者确认）：A<B<…<Z<AA<AB<…<AZ<BA<BB<…
// 即 26 进制、A=1（没有 0）。所以 A=1、Z=26、AA=27、AZ=52、BA=53，可以无限延伸。
// 这不是"尽力估计"，是确定规则——排序可以放心依赖它。
function lettersToRank(letters) {
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

export function rowToRank(raw) {
  if (raw == null) return null
  const s = String(raw).trim().toUpperCase()
  if (s === '') return null
  if (/^\d+$/.test(s)) return Number(s)
  // ⚠️ 字母排要**先于**「排」分支判：真实数据里有 "BF排1x" 这种（BF 是排、1x 是座位号），
  // 交给下面的 parseRowRange 会把座位号 1 当成排号，把最后一排读成第 1 排。
  const alpha = s.match(/^([A-Z]+)\s*排?/)
  if (alpha) return lettersToRank(alpha[1])
  if (/排/.test(s)) {
    const rr = parseRowRange(s)
    return rr.row_from ?? null
  }
  return null
}

// 中文排范围：前5排→{1,5}；1-5排→{1,5}；第3排/3排→{3,3}。（通用中文表用）
export function parseRowRange(raw) {
  const s = String(raw ?? '').trim()
  if (s === '') return { row_from: null, row_to: null }
  const range = s.match(/(\d+)\s*[-~至到]\s*(\d+)/)
  if (range) {
    const a = Number(range[1]); const b = Number(range[2])
    return { row_from: Math.min(a, b), row_to: Math.max(a, b) }
  }
  const front = s.match(/前\s*([零一二两三四五六七八九十\d]+)\s*排/) ||
                s.match(/([零一二两三四五六七八九十\d]+)\s*排\s*(?:以内|以前|之内)/)
  if (front) {
    const n = toNumber(front[1])
    return n == null ? { row_from: null, row_to: null } : { row_from: 1, row_to: n }
  }
  const single = s.match(/第?\s*([零一二两三四五六七八九十\d]+)\s*排/)
  if (single) {
    const n = toNumber(single[1])
    return n == null ? { row_from: null, row_to: null } : { row_from: n, row_to: n }
  }
  return { row_from: null, row_to: null }
}

// 日期归一：8月21日 / 8/21 / 2026-08-21 → "8.21"
export function normalizeDate(raw) {
  if (raw == null) return null
  const s = String(raw).trim()
  if (s === '') return null
  let m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/)
  if (m) return `${Number(m[1])}.${Number(m[2])}`
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/)              // 无分隔的 20260808 → 8.8（否则会被当成另一个日期，同一天裂成两个）
  if (m) return `${Number(m[2])}.${Number(m[3])}`
  m = s.match(/\d{4}[.\-/](\d{1,2})[.\-/](\d{1,2})/)   // 完整年月日先匹配，避免误取
  if (m) return `${Number(m[1])}.${Number(m[2])}`
  m = s.match(/(\d{1,2})[.\-/](\d{1,2})/)
  if (m) return `${Number(m[1])}.${Number(m[2])}`
  return s
}

// 跨表聚合的位置键：同 演出日期+分区+排 视为同一个"位置"（不含卖家/价格/时间）。
// 用于「关注」与聚合追踪。前后端必须用同一套归一，故放这里统一导出。
export function positionKey(l) {
  const norm = (v) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '')
  const position = l.section_scope === SECTION_SCOPE_FACE_TIER_RANDOM ? `FACE:${norm(l.face_price)}` : norm(l.section)
  return [norm(l.show_date), position, norm(l.row_label)].join('|')
}

// 价格：¥4200 / 4200元 / 4.2k / 4,200 → 数字。"sold/已出/已售" → null（状态另判）。
export function parsePrice(raw) {
  if (raw == null) return null
  if (typeof raw === 'number') return raw
  let s = String(raw).trim().replace(/[,，\s]/g, '')
  if (/sold|已出|已售|售罄/i.test(s)) return null
  const k = s.match(/^[¥￥$]?([\d.]+)\s*[kK千]$/)
  if (k) return Math.round(Number(k[1]) * 1000)
  const m = s.match(/([\d.]+)/)
  return m ? Number(m[1]) : null
}

// 模型偶尔会把表里唯一的人民币售价复制到 price 和 face_price 两个字段。
// 若两者相同且逐字溯源里没有明确的「原价/票面」证据，宁可丢掉可选的原价，
// 也不能让人民币售价冒充当地币种票面价，污染加价倍数和原价互校。
const FACE_PRICE_EVIDENCE = /原价|票面|面值|face\s*(?:price|value)/i

export function reliableFacePrice(raw) {
  const face = parsePrice(raw?.face_price ?? raw?.票面 ?? raw?.票价)
  if (face == null) return null
  const price = parsePrice(raw?.price ?? raw?.售价 ?? raw?.金额)
  if (price == null || face !== price) return face
  const evidence = [raw?.source_excerpt, raw?.note, raw?.备注, raw?.描述]
    .filter(Boolean).join(' ')
  return FACE_PRICE_EVIDENCE.test(evidence) ? face : null
}

// 给模型原始输出使用：确认页出现前先去掉可疑 face_price。
export function sanitizeListingFacePrice(raw) {
  const face = reliableFacePrice(raw)
  if (face === raw?.face_price) return raw
  return { ...raw, face_price: face }
}

function isSold(raw) {
  return /sold|已出|已售|售罄|下架/i.test(String(raw ?? ''))
}

// 部分黄牛表把楼层写在“区域”列，把真正的区和排写在“位置”列：
//   section=1F, row=C2区1排 → section=C2, row=1排
// 只在两侧都明确命中时纠偏；普通 1F + AH 不猜，避免误改正常数据。
export function repairFloorSection(rawSection, rawRow) {
  const floor = String(rawSection ?? '').trim().replace(/\s+/g, '')
  if (!/^(?:\d+F|FLOOR|\d+楼|\d+層)$/i.test(floor)) return { section: rawSection ?? null, row_label: rawRow ?? null, floor: null }
  const text = String(rawRow ?? '').trim()
  const m = text.match(/^([A-Za-z]{1,3}\d{0,2})\s*[区區]\s*(\d+)\s*排$/i)
  if (!m) return { section: rawSection ?? null, row_label: rawRow ?? null, floor: null }
  return { section: m[1].toUpperCase(), row_label: `${m[2]}排`, floor }
}

// 把一条原始/半结构化 listing 归一化为标准字段（不改动溯源字段）。
// 有些表把「区 + 排 + 座位」打包在同一列（列名可能叫「虚拟位置」「位置」「座位信息」…）。
// prompt 已经要求拆开，但**prompt 约束不可信**（本项目既定判断），这里做一道确定性兜底。
//
// 克制原则（同 repairFloorSection）：只在出现「<数字>排」这种**无歧义**结构时才动手。
// 正常区名不会含「排」字（"前排区" 这类没有数字紧邻，不会命中）。拆不出区名就原样不动，
// 宁可留着让用户在纠错页改，也不能把好数据搞坏。
//
// 实测触发场景：某表的「虚拟位置」列写 `라 区域 2 排 1X`，模型把整段塞进 section，
// 还把座位号首位 1 当成了排号 → 区、排全错。
export function unpackSeatText(rawSection, rawRow, rawSeat) {
  const asIs = { section: rawSection ?? null, row_label: rawRow ?? null, seat_no: rawSeat ?? null }
  const text = String(rawSection ?? '').trim()
  const m = text.match(/^(.*?)\s*(\d+)\s*排\s*(.*)$/)
  if (!m) return asIs
  // 去掉尾部的「区/區/区域」——那是列里的说明词，不属于区名
  const sec = m[1].replace(/\s*[区區]域?\s*$/, '').trim()
  if (!sec) return asIs
  const seat = m[3].trim()
  // 掩码座位（1X）常配一列单独的取值范围（(7-9) / 0-3）。模型把范围填在 seat_no 里，
  // 打包串里则是掩码本身 —— 两个都要，合成 `1X(7-9)` 才是完整座位号。
  const extra = String(rawSeat ?? '').trim()
  const isRange = /^\(?\d+\s*[-~至到]\s*\d+\)?$/.test(extra)
  const seatNo = seat
    ? (isRange ? `${seat}(${extra.replace(/[()]/g, '')})` : seat)
    : (extra || null)
  return { section: sec, row_label: `${m[2]}排`, seat_no: seatNo }
}

export function normalizeListing(raw) {
  const floorFixed = repairFloorSection(raw.section, raw.row_label ?? raw.row ?? raw.row_range)
  // 再兜一道「一列打包了区+排+座位」的情况
  const repaired = { ...floorFixed, ...unpackSeatText(floorFixed.section, floorFixed.row_label, raw.seat_no) }
  const rowLabel = (repaired.row_label ?? '') || null
  const randomBySection = isRandomSection(raw.section)
  const sectionScope = raw.section_scope === SECTION_SCOPE_FACE_TIER_RANDOM || randomBySection
    ? SECTION_SCOPE_FACE_TIER_RANDOM
    : SECTION_SCOPE_EXACT
  const section = sectionScope === SECTION_SCOPE_FACE_TIER_RANDOM ? null : normalizeSection(repaired.section)
  const priceRaw = raw.price ?? raw.售价 ?? raw.金额
  const sold = raw.status === 'sold' || raw.sold === true || isSold(priceRaw) || isSold(raw.status)
  return {
    seller_label: raw.seller_label ?? raw.seller ?? null,
    show_date: normalizeDate(raw.show_date ?? raw.date),
    section_type: raw.section_type ? String(raw.section_type) : inferSectionType(section),
    section,
    section_scope: sectionScope,
    row_label: rowLabel ? String(rowLabel).trim() : null,
    row_rank: rowToRank(rowLabel),
    seat_no: repaired.seat_no ?? null,
    quantity: raw.quantity != null ? toNumber(raw.quantity) : null,
    price: parsePrice(priceRaw),
    face_price: reliableFacePrice(raw),
    currency: 'CNY',
    status: sold ? 'sold' : 'available',
    note: raw.note ?? raw.备注 ?? raw.描述 ?? (repaired.floor ? `楼层 ${repaired.floor}` : null),
    source_excerpt: raw.source_excerpt ?? null,
    source_bbox: raw.source_bbox ? (typeof raw.source_bbox === 'string' ? raw.source_bbox : JSON.stringify(raw.source_bbox)) : null,
    source_locator: raw.source_locator ?? null,
  }
}
