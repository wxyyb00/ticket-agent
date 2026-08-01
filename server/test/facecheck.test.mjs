import { describe, it, expect } from 'vitest'
import { compareFaces, autoSeedFaces } from '../lib/facecheck.mjs'

const L = (section, face, extra = {}) => ({
  id: extra.id ?? 0, upload_id: extra.upload_id ?? 1,
  section, face_price: face,
  seller_label: extra.seller ?? '粉色表', source_excerpt: extra.ex ?? `${section} ${face}`,
})
const T = (section, face) => ({ section, face_price: face })

describe('compareFaces 报价原价互校海报', () => {
  it('一致的区不出现(无事不扰)', () => {
    const out = compareFaces([L('A4', 6500), L('B2', 7900)], [T('A4', 6500), T('B2', 7900)])
    expect(out).toEqual([])
  })

  it('不一致 → mismatch,带报价众数和 tiers 现值', () => {
    const out = compareFaces(
      [L('A4', 6500), L('A4', 6500), L('A4', 6500)],
      [T('A4', 5500)],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ section: 'A4', quote_face: 6500, votes: 3, tier_faces: [5500], kind: 'mismatch', confident: true })
  })

  it('tiers 里没有的区 → missing', () => {
    const out = compareFaces([L('SM', 9800), L('SM', 9800)], [T('A4', 6500)])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ section: 'SM', quote_face: 9800, kind: 'missing', tier_faces: [], confident: true })
  })

  it('孤证不 confident(仅展示,不给一键采纳)', () => {
    const out = compareFaces([L('C1', 5000)], [T('C1', 5500)])
    expect(out[0].confident).toBe(false)
    expect(out[0].votes).toBe(1)
  })

  it('报价间有分歧 → 取众数,votes<total 暴露分歧', () => {
    const out = compareFaces(
      [L('B3', 6000), L('B3', 6000), L('B3', 6600)],
      [T('B3', 5000)],
    )
    expect(out[0]).toMatchObject({ quote_face: 6000, votes: 2, total: 3 })
  })

  it('众数并列时取较小值(黄牛更可能把原价抄高)', () => {
    const out = compareFaces([L('D1', 7000), L('D1', 8000)], [])
    expect(out[0].quote_face).toBe(7000)
  })

  it('一区多价(VIP/普通同区):命中任一档算一致;都不命中标 multi_tier', () => {
    const tiers = [T('F17', 198000), T('F17', 154000)]
    expect(compareFaces([L('F17', 154000)], tiers)).toEqual([])
    const out = compareFaces([L('F17', 120000), L('F17', 120000)], tiers)
    expect(out[0]).toMatchObject({ kind: 'mismatch', multi_tier: true, tier_faces: [198000, 154000] })
  })

  it('无原价的报价行被忽略;tiers face 为 null 视同缺失', () => {
    const out = compareFaces(
      [L('A1', null), L('A2', 7900), L('A2', 7900)],
      [{ section: 'A2', face_price: null }],
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ section: 'A2', kind: 'missing' })
  })

  it('evidence 溯源齐全(listing_id/upload_id/卖家/原文)', () => {
    const out = compareFaces(
      [L('A4', 6500, { id: 42, upload_id: 7, seller: '橙色表', ex: 'A4区 原价6500' })],
      [T('A4', 5500)],
    )
    expect(out[0].evidence).toEqual([
      expect.objectContaining({ listing_id: 42, upload_id: 7, seller_label: '橙色表', source_excerpt: 'A4区 原价6500', face_price: 6500 }),
    ])
  })

  it('confident 的建议排在孤证前面', () => {
    const out = compareFaces(
      [L('Z9', 1000), L('A4', 6500), L('A4', 6500)],
      [T('Z9', 900), T('A4', 5500)],
    )
    expect(out.map((s) => s.section)).toEqual(['A4', 'Z9'])
  })
})

describe('autoSeedFaces 报价截图自动建立原价基准（待核对）', () => {
  it('tiers 里没有的区 + ≥2 条一致 → 自动 seed', () => {
    const seeds = autoSeedFaces([L('SM', 9800), L('SM', 9800)], [])
    expect(seeds).toEqual([{ section: 'SM', face_price: 9800, votes: 2 }])
  })

  it('已存在的区不重复 seed（绝不覆盖已有档）', () => {
    // A4 已在 tiers（且对得上）→ compareFaces 不产出 → 不 seed
    const seeds = autoSeedFaces([L('A4', 6500), L('A4', 6500)], [T('A4', 6500)])
    expect(seeds).toEqual([])
  })

  it('mismatch（tiers 有该区但对不上）不 seed —— 冲突交给人工校对，不静默改价', () => {
    const seeds = autoSeedFaces([L('A4', 6500), L('A4', 6500)], [T('A4', 5500)])
    expect(seeds).toEqual([])   // kind==='mismatch'，被 filter 掉
  })

  // 孤证 = 有价但不可信 → **完全不 seed**（建了等于把存疑的价写进基准）。
  // 它在校对块里显示存疑，用户点「仍采纳」即可建档。
  it('孤证（仅 1 条报价）不 seed，留给 face-check 存疑建议', () => {
    const seeds = autoSeedFaces([L('C1', 5000)], [])
    expect(seeds).toEqual([])
  })

  it('多区混合：只挑 confident+missing 的（孤证/已有档都不动）', () => {
    const seeds = autoSeedFaces(
      [L('SM', 9800), L('SM', 9800),   // missing + confident → 连价一起建
       L('C1', 5000),                   // missing 但孤证 → 不 seed
       L('A4', 6500), L('A4', 6500)],   // 已有档 → 完全不动
      [T('A4', 6500)],
    )
    expect(seeds).toEqual([{ section: 'SM', face_price: 9800, votes: 2 }])
  })
})

describe('autoSeedFaces：没有原价的区也要建档', () => {
  it('只在报价里出现、读不到原价 → 仍建档，原价留空', () => {
    const seeds = autoSeedFaces([{ section: 'F12', price: 3000, face_price: null }], [])
    expect(seeds).toEqual([{ section: 'F12', face_price: null, votes: 0 }])
  })

  it('有可信原价的连价一起建；整列没原价的建空档', () => {
    const seeds = autoSeedFaces([
      { section: 'A2', price: 1, face_price: 7900 },
      { section: 'A2', price: 2, face_price: 7900 },
      { section: 'F12', price: 3, face_price: null },
    ], [])
    expect(seeds).toContainEqual({ section: 'A2', face_price: 7900, votes: 2 })
    expect(seeds).toContainEqual({ section: 'F12', face_price: null, votes: 0 })
  })

  it('tiers 里已有的区不重复建（绝不覆盖海报确认/手动的档）', () => {
    const seeds = autoSeedFaces(
      [{ section: 'A2', price: 1, face_price: null }],
      [{ section: 'A2', face_price: 7900 }],
    )
    expect(seeds).toEqual([])
  })

  it('同一个区出现多次只建一条', () => {
    const seeds = autoSeedFaces(
      [{ section: 'F12', face_price: null }, { section: 'F12', face_price: null }], [])
    expect(seeds).toHaveLength(1)
  })

  it('有原价但孤证的区 → 完全不建（有价但不可信，交给校对块）', () => {
    expect(autoSeedFaces([{ section: 'B3', price: 1, face_price: 5000 }], [])).toEqual([])
  })

  it('同一个区：有的行有价有的没价 → 按"有价"处理，不建空档', () => {
    const seeds = autoSeedFaces([
      { section: 'B3', price: 1, face_price: 5000 },
      { section: 'B3', price: 2, face_price: null },
    ], [])
    expect(seeds).toEqual([])
  })
})

describe('忽略过的区不再提示（对应前端「✕ 删除」）', () => {
  it('传入 ignoredSections → 该区的建议消失，其余不受影响', () => {
    const ls = [L('C1', 5000), L('D2', 6000), L('D2', 6000)]
    expect(compareFaces(ls, []).map((x) => x.section).sort()).toEqual(['C1', 'D2'])
    expect(compareFaces(ls, [], ['C1']).map((x) => x.section)).toEqual(['D2'])
  })

  it('忽略名单按归一化后的区代码比对（a2 == A2）', () => {
    expect(compareFaces([L('A2', 100)], [], ['a2'])).toEqual([])
  })

  it('不传忽略名单时行为不变（向后兼容）', () => {
    expect(compareFaces([L('C1', 5000)], []).length).toBe(1)
  })
})
