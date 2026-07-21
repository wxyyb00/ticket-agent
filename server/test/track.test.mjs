import { describe, it, expect } from 'vitest'
import {
  dedupeSourcesByUpload, groupByTable, tablePoints,
  carryForward, minEnvelope, daysBetween, buildPositionTrack, isNearDuplicate,
} from '../lib/track.mjs'

describe('dedupeSourcesByUpload 各表报价按上传去重', () => {
  it('同一 upload 多条(多座位)只留一张，一张表一次上传=一张图', () => {
    const out = dedupeSourcesByUpload([
      { upload_id: 1, status: 'available', price: 7000 },
      { upload_id: 1, status: 'available', price: 7000 },
      { upload_id: 2, status: 'available', price: 6500 },
    ])
    expect(out).toHaveLength(2)
    expect(out.map((s) => s.upload_id).sort()).toEqual([1, 2])
  })

  it('同 upload 取最低在售价作代表', () => {
    const out = dedupeSourcesByUpload([
      { upload_id: 1, status: 'available', price: 9000 },
      { upload_id: 1, status: 'available', price: 8000 },
    ])
    expect(out).toHaveLength(1)
    expect(out[0].price).toBe(8000)
  })

  it('在售优先于售罄', () => {
    const out = dedupeSourcesByUpload([
      { upload_id: 1, status: 'sold', price: null },
      { upload_id: 1, status: 'available', price: 12000 },
    ])
    expect(out[0].status).toBe('available')
    expect(out[0].price).toBe(12000)
  })

  it('全售罄则保留售罄那条', () => {
    const out = dedupeSourcesByUpload([
      { upload_id: 5, status: 'sold', price: null },
      { upload_id: 5, status: 'sold', price: null },
    ])
    expect(out).toHaveLength(1)
    expect(out[0].status).toBe('sold')
  })

  it('不同 upload 各保留一条', () => {
    const out = dedupeSourcesByUpload([
      { upload_id: 1, status: 'available', price: 100 },
      { upload_id: 2, status: 'available', price: 200 },
      { upload_id: 3, status: 'sold', price: null },
    ])
    expect(out).toHaveLength(3)
  })

  it('空输入 → 空数组', () => {
    expect(dedupeSourcesByUpload([])).toEqual([])
    expect(dedupeSourcesByUpload(null)).toEqual([])
  })
})

// ── carry-forward 趋势线 ──────────────────────────────────────────
// 一条快照行；captured_at 由用户填的报价日期推出（见 index.mjs capturedAtFrom）。
const L = (seller, date, price, status = 'available') =>
  ({ seller_label: seller, captured_at: `${date} 00:00:00`, price, status })

describe('groupByTable 表的身份', () => {
  it('seller_label 精确匹配，只差空格/大小写也是不同的表', () => {
    // 用户已明确确认：库里这些写法是不同的表，绝不能归一合并。
    const m = groupByTable([
      L('PPW曼谷(粉色表)', '2026-07-18', 12500),
      L('PPW 曼谷(粉色表)', '2026-07-18', 12500),
      L('ppw曼谷(橙色表)', '2026-07-18', 9000),
      L('PPW曼谷(橙色表)', '2026-07-18', 9000),
    ])
    expect(m.size).toBe(4)
  })

  it('listing 没有 seller_label 时回退到 upload 的', () => {
    const m = groupByTable([{ captured_at: '2026-07-18', price: 100, status: 'available', upload_id: 7 }],
      () => '蓝色表')
    expect([...m.keys()]).toEqual(['蓝色表'])
  })

  it('两边都没有 → 未命名来源', () => {
    const m = groupByTable([{ captured_at: '2026-07-18', price: 100, status: 'available' }])
    expect([...m.keys()]).toEqual(['未命名来源'])
  })
})

describe('tablePoints 一张表每天一个观测点', () => {
  it('同一天多条(多座位)取最低在售价', () => {
    // 真实样本：upload #58 同一天同一位置有两条 ¥12500
    const pts = tablePoints([
      L('粉', '2026-07-18', 12500),
      L('粉', '2026-07-18', 12500),
      L('粉', '2026-07-18', 13800),
    ])
    expect(pts).toEqual([{ date: '2026-07-18', price: 12500, status: 'available' }])
  })

  it('当天全售罄 → price null、status sold', () => {
    const pts = tablePoints([L('粉', '2026-07-18', null, 'sold')])
    expect(pts).toEqual([{ date: '2026-07-18', price: null, status: 'sold' }])
  })

  it('同天有在售也有售罄 → 在售优先', () => {
    const pts = tablePoints([L('粉', '2026-07-18', null, 'sold'), L('粉', '2026-07-18', 12500)])
    expect(pts[0].price).toBe(12500)
    expect(pts[0].status).toBe('available')
  })
})

describe('carryForward 报价在被覆盖前一直有效', () => {
  const dates = ['2026-07-13', '2026-07-18', '2026-07-20']

  it('没更新的那天沿用上一次报价，并标 carried', () => {
    const out = carryForward([{ date: '2026-07-18', price: 12500, status: 'available' }], dates)
    expect(out[1]).toMatchObject({ price: 12500, real: true, carried: false })
    expect(out[2]).toMatchObject({ price: 12500, real: false, carried: true })
  })

  it('首次观测之前不反向填充', () => {
    const out = carryForward([{ date: '2026-07-18', price: 12500, status: 'available' }], dates)
    expect(out[0].price).toBe(null)
    expect(out[0].carried).toBe(false)
  })

  it('售罄是终止符，之后不再延续价格', () => {
    const out = carryForward([
      { date: '2026-07-13', price: 24000, status: 'available' },
      { date: '2026-07-18', price: null, status: 'sold' },
    ], dates)
    expect(out[0].price).toBe(24000)
    expect(out[1].price).toBe(null)
    expect(out[2].price).toBe(null)   // 不能把售罄前的 24000 延续过来
  })
})

describe('minEnvelope 当前可买最低', () => {
  it('跨表取最低，并带出是哪张表', () => {
    const dates = ['2026-07-18', '2026-07-20']
    const tables = [
      { seller: '蓝', points: carryForward([{ date: '2026-07-18', price: 14000, status: 'available' }, { date: '2026-07-20', price: 14000, status: 'available' }], dates) },
      { seller: '粉', points: carryForward([{ date: '2026-07-18', price: 12500, status: 'available' }], dates) },
    ]
    const env = minEnvelope(tables, dates)
    expect(env[1]).toMatchObject({ price: 12500, seller: '粉', carried: true })
  })

  it('售罄的表不参与包络', () => {
    const dates = ['2026-07-18', '2026-07-20']
    const tables = [
      { seller: '蓝', points: carryForward([{ date: '2026-07-18', price: 14000, status: 'available' }], dates) },
      { seller: '粉', points: carryForward([{ date: '2026-07-18', price: 12500, status: 'available' }, { date: '2026-07-20', price: null, status: 'sold' }], dates) },
    ]
    expect(minEnvelope(tables, dates)[1]).toMatchObject({ price: 14000, seller: '蓝' })
  })
})

describe('daysBetween', () => {
  it('按整天算，跨月正确', () => {
    expect(daysBetween('2026-07-18', '2026-07-21')).toBe(3)
    expect(daysBetween('2026-07-31', '2026-08-01')).toBe(1)
    expect(daysBetween('2026-07-18', '2026-07-18')).toBe(0)
    expect(daysBetween(null, '2026-07-21')).toBe(null)
  })
})

describe('buildPositionTrack 真实场景回归', () => {
  // 用户实报的 bug：event 13 的 8.22|B2|BG排。
  // 粉色表 7/18 报 ¥12500 后没再更新，旧算法在 7/20 报「最低 ¥14000」，
  // 但那天真正能买到的最低价是粉色表的 ¥12500（3 天前的报价，仍然有效）。
  const BLUE = 'PPW取票后回国或者闪送(蓝色表)'
  const PINK = 'PPW 曼谷(粉色表)'
  const listings = [
    L(BLUE, '2026-07-13', 24000),
    L(BLUE, '2026-07-18', 14000),
    L(PINK, '2026-07-18', 12500),
    L(PINK, '2026-07-18', 12500),   // 同一次上传的第二个座位
    L(BLUE, '2026-07-20', 14000),
  ]
  const track = buildPositionTrack(listings, { today: '2026-07-21' })

  it('日期轴 = 各表观测日期的并集', () => {
    expect(track.dates).toEqual(['2026-07-13', '2026-07-18', '2026-07-20'])
  })

  it('7/20 的最低价是粉色表延续下来的 12500，而不是当天唯一在更新的蓝色表 14000', () => {
    const last = track.envelope[track.envelope.length - 1]
    expect(last.price).toBe(12500)
    expect(last.seller).toBe(PINK)
    expect(last.carried).toBe(true)
  })

  it('current 指向粉色表，并标出报价已是 3 天前', () => {
    expect(track.current).toMatchObject({ price: 12500, seller: PINK, as_of: '2026-07-18', days_stale: 3 })
  })

  it('蓝色表 7/13 之前没有点，粉色表 7/13 也没有点', () => {
    const pink = track.tables.find((t) => t.seller === PINK)
    expect(pink.points[0].price).toBe(null)     // 粉色表 7/13 还没进场
  })

  it('跳水按包络线首→末算', () => {
    expect(track.drop).toMatchObject({ from: 24000, to: 12500, delta: -11500 })
  })

  it('没有任何在售报价时 current / drop 为 null', () => {
    const t = buildPositionTrack([L('蓝', '2026-07-18', null, 'sold')], { today: '2026-07-21' })
    expect(t.current).toBe(null)
    expect(t.drop).toBe(null)
  })
})

describe('isNearDuplicate 表名疑似打歪', () => {
  it('仅差空格/大小写 → true(提示用,不合并)', () => {
    expect(isNearDuplicate('PPW曼谷(粉色表)', 'PPW 曼谷(粉色表)')).toBe(true)
    expect(isNearDuplicate('sm代购', 'SM代购')).toBe(true)
  })
  it('完全相同或实质不同 → false', () => {
    expect(isNearDuplicate('粉色表', '粉色表')).toBe(false)
    expect(isNearDuplicate('粉色表', '蓝色表')).toBe(false)
    expect(isNearDuplicate('', '粉色表')).toBe(false)
    expect(isNearDuplicate(null, '粉色表')).toBe(false)
  })
})
