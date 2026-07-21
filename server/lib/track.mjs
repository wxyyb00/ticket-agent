// 追踪页「各表报价」的聚合辅助（纯函数，可单测）。
// 一张表(一次上传)在某位置可能有多条 listing（多座位）→ 展示时只出**一张**代表图，
// 否则同一张表同一天会出现重复缩略图。代表 = 优先在售、再取最低价。
export function dedupeSourcesByUpload(sources) {
  const byUp = new Map()
  for (const s of sources || []) {
    const cur = byUp.get(s.upload_id)
    if (!cur) { byUp.set(s.upload_id, s); continue }
    const better = (s.status === 'available' && cur.status !== 'available') ||
      (s.status === cur.status && s.price != null && (cur.price == null || s.price < cur.price))
    if (better) byUp.set(s.upload_id, s)
  }
  return [...byUp.values()]
}

// ── 趋势线：每张表一根阶梯线 + 最低价包络线 ─────────────────────────
//
// 语义的关键：**一条报价在被同一张表的新报价覆盖之前一直有效**。
// 各表更新频率天差地别（有的两天一更，有的一周没动静），所以「按天取所有表的最低价」
// 是错的——某天某张表没出现，不代表它的票没了或涨价了，只代表那天没人传新截图。
//
// 实测踩过的坑（event 13，位置 8.22|B2|BG）：
//   蓝色表 7/13 ¥24000 → 7/18 ¥14000 → 7/20 ¥14000
//   粉色表 7/18 ¥12500 → (没再更新)
// 旧算法在 7/20 报「最低 ¥14000」，但那天真正能买到的最低价是粉色表的 ¥12500。
// 差 ¥1500，正是这个应用要解决的问题。
//
// ⚠️ **表的身份 = seller_label 原始字符串，精确匹配，不做任何归一。**
// 库里确实存在只差一个空格（"PPW曼谷(粉色表)" / "PPW 曼谷(粉色表)"）或只差大小写的表名，
// 用户已确认**它们是不同的表**。别"好心"加 .toLowerCase() / .replace(/\s/g,'')——
// 把两张表并成一根线会让价格曲线串味，进而算错「当前可买最低」。

// 新表名和已有表名「仅差空格/大小写」→ 很可能是打歪了同一张表。
// 只用来在上传后**提示**用户去纠错页改名，绝不自动合并（见上面的警告）。
export function isNearDuplicate(a, b) {
  if (!a || !b || a === b) return false
  const fold = (s) => String(s).replace(/\s+/g, '').toLowerCase()
  return fold(a) === fold(b)
}

const UNNAMED = '未命名来源'

// 按表分组。key 取 listing 自带的 seller_label，缺失则回退到所属 upload 的。
export function groupByTable(listings, sellerOf = () => null) {
  const m = new Map()
  for (const l of listings || []) {
    const k = l.seller_label || sellerOf(l) || UNNAMED
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(l)
  }
  return m
}

// 一张表 → 每个报价日期一个观测点。
// 同一天同一表可能有多条（多座位，如 upload #58 的两条 ¥12500）→ 取最低在售价；
// 当天全部售罄则记 {price: null, status: 'sold'}。
export function tablePoints(listings) {
  const byDate = new Map()
  for (const l of listings || []) {
    const date = String(l.captured_at ?? '').slice(0, 10)
    if (!date) continue
    const cur = byDate.get(date)
    const avail = l.status === 'available' && l.price != null
    if (!cur) { byDate.set(date, { date, price: avail ? l.price : null, status: avail ? 'available' : 'sold' }); continue }
    if (avail && (cur.status !== 'available' || l.price < cur.price)) {
      byDate.set(date, { date, price: l.price, status: 'available' })
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
}

// 在完整日期轴上前向填充一张表的观测点。
//   首次观测之前          → null（不反向填充：那天这张表还没进场，不能假装它有价）
//   观测日                → { price, real: true }
//   观测日之后到下次观测前 → 沿用上一个值，{ carried: true }
//   售罄之后              → null（sold 是终止符，不再延续价格）
export function carryForward(points, dates) {
  const byDate = new Map((points || []).map((p) => [p.date, p]))
  const out = []
  let held = null          // 最近一次「在售」观测的价格；售罄或未开始时为 null
  let started = false
  for (const d of dates || []) {
    const obs = byDate.get(d)
    if (obs) {
      started = true
      held = obs.status === 'available' ? obs.price : null
      out.push({ date: d, price: held, status: obs.status, real: true, carried: false })
    } else if (!started) {
      out.push({ date: d, price: null, status: null, real: false, carried: false })
    } else {
      out.push({ date: d, price: held, status: held == null ? 'sold' : 'available', real: false, carried: held != null })
    }
  }
  return out
}

// 各表 carry-forward 之后，每个日期取最低在售价。带出 seller —— 前端要显示这个价来自哪张表。
export function minEnvelope(tables, dates) {
  return (dates || []).map((d, i) => {
    let best = null
    for (const t of tables || []) {
      const p = t.points[i]
      if (!p || p.price == null) continue
      if (best == null || p.price < best.price) best = { price: p.price, seller: t.seller, carried: p.carried }
    }
    return { date: d, price: best?.price ?? null, seller: best?.seller ?? null, carried: best?.carried ?? false }
  })
}

// 两个 YYYY-MM-DD 相差几天（用 UTC 中午避开夏令时/时区偏移把整天算错）。
export function daysBetween(from, to) {
  if (!from || !to) return null
  const p = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return Date.UTC(y, m - 1, d, 12) }
  const a = p(from), b = p(to)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null
  return Math.round((b - a) / 86400000)
}

// 一个关注位置的完整趋势数据。listings 是该位置的全部快照行（跨表、跨日期）。
export function buildPositionTrack(listings, { today, sellerOf = () => null } = {}) {
  const grouped = groupByTable(listings, sellerOf)
  const dates = [...new Set([...grouped.values()].flatMap((ls) => tablePoints(ls).map((p) => p.date)))]
    .sort((a, b) => (a < b ? -1 : 1))

  const tables = [...grouped.entries()].map(([seller, ls]) => {
    const pts = tablePoints(ls)
    const last = pts[pts.length - 1] ?? null
    return {
      seller,
      points: carryForward(pts, dates),
      last_seen: last?.date ?? null,
      last_price: last?.price ?? null,
      last_status: last?.status ?? null,
      days_stale: last ? daysBetween(last.date, today) : null,
    }
  })
  // 当前最低的表排前面，方便前端直接按序渲染图例
  tables.sort((a, b) => (a.last_price ?? Infinity) - (b.last_price ?? Infinity))

  const envelope = minEnvelope(tables, dates)
  const live = envelope.filter((e) => e.price != null)
  const firstLive = live[0] ?? null
  const lastLive = live[live.length - 1] ?? null

  // 「当前可买最低」= 包络线最后一个有价的点。它可能来自一张几天没更新的表 ——
  // 所以要一并给出 as_of / days_stale，让用户自己判断这个价还靠不靠谱。
  const winner = lastLive ? tables.find((t) => t.seller === lastLive.seller) : null
  const current = lastLive
    ? { price: lastLive.price, seller: lastLive.seller, as_of: winner?.last_seen ?? lastLive.date, days_stale: winner?.days_stale ?? null }
    : null

  const drop = firstLive && lastLive && live.length > 1
    ? { from: firstLive.price, to: lastLive.price, delta: lastLive.price - firstLive.price }
    : null

  return { dates, tables, envelope, current, drop }
}
