// 上传兜底：解析结果入库前的 sanity 检查（纯函数，可单测）。
// 立场：**只警告、不拦截**。涉钱的事人工过目（CLAUDE.md 的 human-in-loop 不变量），
// 这里负责把"这图可能不对"喊出来，最终由用户决定要不要留。

import { normalizeDate } from './normalize.mjs'

// 把艺人/团名归一到可比较形式：去空格/标点、转大写。
// 'TOMORROW X TOGETHER' → 'TOMORROWXTOGETHER'
export function normalizeArtist(raw) {
  return String(raw ?? '').toUpperCase().replace(/[\s\-_·・.,'"()（）]/g, '')
}

// 两个团名算不算"对得上"：完全相同，或一方是另一方的子串（TXT vs TXT曼谷场）。
export function artistMatches(a, b) {
  const x = normalizeArtist(a), y = normalizeArtist(b)
  if (!x || !y) return true          // 有一边缺信息 → 不下判断，不算冲突
  return x === y || x.includes(y) || y.includes(x)
}

const CITY_ALIASES = new Map([
  ['澳门', 'MACAU'], ['澳門', 'MACAU'], ['MACAO', 'MACAU'], ['MACAU', 'MACAU'],
  ['香港', 'HONGKONG'], ['HONGKONG', 'HONGKONG'],
  ['曼谷', 'BANGKOK'], ['BANGKOK', 'BANGKOK'],
  ['首尔', 'SEOUL'], ['首爾', 'SEOUL'], ['SEOUL', 'SEOUL'],
  ['东京', 'TOKYO'], ['東京', 'TOKYO'], ['TOKYO', 'TOKYO'],
  ['大阪', 'OSAKA'], ['OSAKA', 'OSAKA'],
])

export function normalizePlace(raw) {
  return String(raw ?? '').toUpperCase().replace(/[\s\-_/·・.,'\x22()（）]/g, '').replace(/市$/, '')
}

// 缺字段不判断；同语言明确不同才冲突。跨中英文且没有已知城市别名时也不武断拦截。
export function placeMatches(a, b, { city = false } = {}) {
  let x = normalizePlace(a), y = normalizePlace(b)
  if (!x || !y) return true
  if (city) { x = CITY_ALIASES.get(x) || x; y = CITY_ALIASES.get(y) || y }
  if (x === y || x.includes(y) || y.includes(x)) return true
  const xCjk = /[\u3400-\u9fff]/.test(x), yCjk = /[\u3400-\u9fff]/.test(y)
  return xCjk !== yCjk
}

function dateKeys(values) {
  const out = new Set()
  for (const raw of values || []) {
    const value = normalizeDate(raw)
    if (/^\d{1,2}\.\d{1,2}$/.test(String(value || ''))) out.add(value)
  }
  return out
}

// 主检查。parsed = 模型返回；event = events 表那行。
// 返回 { level: 'ok'|'warn', warnings: [{code, message}] }
export function checkUploadSanity(parsed, event, normalizedRows) {
  const warnings = []
  const p = parsed || {}
  const rows = Array.isArray(p.listings) ? p.listings : []

  if (p.doc_type === 'other') {
    warnings.push({ code: 'not_ticket', message: '这张图看起来不是票务报价表（模型判定为无关图片）。传错了吗？' })
  } else if (p.doc_type === 'poster') {
    warnings.push({ code: 'is_poster', message: '这看起来是官方购票海报，不是黄牛报价表。海报请在「＋新建/海报」里传，用来读各区原价。' })
  }

  if (!artistMatches(p.artist_hint, event?.artist)) {
    warnings.push({
      code: 'artist_mismatch',
      message: `图上写的是「${p.artist_hint}」，当前场次是「${event?.artist}」。可能选错演唱会或传错图。`,
    })
  }

  if (!placeMatches(p.city_hint, event?.city, { city: true })) {
    warnings.push({
      code: 'city_mismatch',
      message: `图上写的城市是「${p.city_hint}」，当前场次城市是「${event?.city}」。可能选错演唱会或传错图。`,
    })
  }

  if (!placeMatches(p.venue_hint, event?.venue)) {
    warnings.push({
      code: 'venue_mismatch',
      message: `图上写的场馆是「${p.venue_hint}」，当前场次场馆是「${event?.venue}」。可能选错演唱会或传错图。`,
    })
  }

  const parsedDates = dateKeys(rows.map((r) => r.show_date ?? r.date))
  const eventDates = dateKeys(String(event?.show_dates || '').split(/[,，、;；\s]+/))
  const conflictingDates = [...parsedDates].filter((d) => !eventDates.has(d))
  if (eventDates.size && conflictingDates.length) {
    warnings.push({
      code: 'show_date_mismatch',
      message: `报价表演出日期「${conflictingDates.join('、')}」不在当前场次日期「${[...eventDates].join('、')}」中。可能选错演唱会或传错图。`,
    })
  }

  if (rows.length === 0 && p.doc_type !== 'other') {
    warnings.push({ code: 'empty', message: '没解析出任何座位行。可能图太糊、不是报价表，或这批本来就没内容。' })
  }

  // ⚠️ 必须看**归一化之后**的行：prompt 现在故意让模型把打包列原样照抄进 section，
  // 由 unpackSeatText 确定性地拆。看原始输出只会满屏误报。
  // 这里要抓的是「拆完仍然带着排号」= 兜底也没搞定的形态，那才需要人工核对。
  const checkRows = Array.isArray(normalizedRows) ? normalizedRows : rows
  const packed = checkRows.filter((r) => /\d\s*排/.test(String(r.section ?? '')))
  if (packed.length) {
    warnings.push({
      code: 'packed_section',
      message: `有 ${packed.length} 行的「分区」里混着排号（如 ${packed[0].section}），`
        + '多半是这张表把区/排/座位挤在同一列、没能自动拆开。请点缩略图进去核对分区和排。',
    })
  }

  // 一行有效 = 至少有区或排、且有售价。全是空壳说明识别质量很差。
  const usable = rows.filter((r) => (r.section || r.row) && r.price != null)
  if (rows.length > 0 && usable.length === 0) {
    warnings.push({ code: 'no_usable_rows', message: `解析出 ${rows.length} 行，但没有一行同时有座位和售价，很可能识别错了。` })
  }

  return { level: warnings.length ? 'warn' : 'ok', warnings }
}

// 海报入口的兜底（/api/parse-poster）。比报价入口更要紧：解析结果会成为**原价基准**，
// 而且路由会拿 event_info 去补全 events 表的空白列 —— 传错团的海报会把别的演出的
// 场馆/日期写进当前场次。所以有 blocking 警告时，调用方必须跳过补全。
export function checkPosterSanity(parsed, event) {
  const warnings = []
  const p = parsed || {}
  const tiers = Array.isArray(p.price_tiers) ? p.price_tiers : []
  const legend = Array.isArray(p.legend) ? p.legend : []

  if (p.doc_type === 'other') {
    warnings.push({ code: 'not_poster', message: '这张图看起来不是官方购票海报（模型判定为无关图片）。传错了吗？' })
  } else if (p.doc_type === 'ticket_table') {
    warnings.push({ code: 'is_ticket_table', message: '这看起来是黄牛报价表，不是官方海报。报价表请到「上传报价」传，那里会解析成逐座位的挂单。' })
  }

  const posterArtist = p.event_info?.artist
  if (!artistMatches(posterArtist, event?.artist)) {
    warnings.push({
      code: 'artist_mismatch',
      message: `海报上写的是「${posterArtist}」，当前场次是「${event?.artist}」。可能选错演唱会或传错海报——继续的话会把海报上的场馆/日期填进这场。`,
    })
  }

  if (tiers.length === 0 && p.doc_type !== 'other' && p.doc_type !== 'ticket_table') {
    warnings.push({ code: 'empty', message: '没从海报读出任何分区。可能图太糊、不是票档图，或座位图和价格表都没拍进来。' })
  }

  // 读出了区却一个价都没有 → 多半根本不是票档图（真海报至少有图例或区旁价格）
  const anyPrice = tiers.some((t) => t.face_price != null)
  if (tiers.length > 0 && !anyPrice && legend.length === 0) {
    warnings.push({ code: 'no_prices', message: `读出了 ${tiers.length} 个分区，但一个价格都没读到。这多半不是带票价的官方票档图。` })
  }

  return { level: warnings.length ? 'warn' : 'ok', warnings }
}
