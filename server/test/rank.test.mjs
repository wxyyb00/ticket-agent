import { describe, it, expect } from 'vitest'
import { matchTier, bestTierIndex, rankListings, attachTierCandidates } from '../lib/rank.mjs'

// 偏好（真实场馆代码）：首选 A2 前5排 > 其次 B2 前3排 > 再次 SM。预算 20000。
const tiers = [
  { section: 'A2', row_max: 5 },
  { section: 'B2', row_max: 3 },
  { section: 'SM' },
]

const L = (o) => ({ status: 'available', currency: 'CNY', ...o })

describe('matchTier', () => {
  it('分区代码宽松相等', () => {
    expect(matchTier(L({ section: 'a2', row_rank: 3 }), tiers[0])).toBe(true)
    expect(matchTier(L({ section: 'B2', row_rank: 3 }), tiers[0])).toBe(false)
  })
  it('row_max 用名次筛，未知名次保守判否', () => {
    expect(matchTier(L({ section: 'A2', row_rank: 8 }), tiers[0])).toBe(false)
    expect(matchTier(L({ section: 'A2', row_rank: null }), tiers[0])).toBe(false)
  })
  it('无 row_max 的 tier 不看排', () => {
    expect(matchTier(L({ section: 'SM', row_rank: null }), tiers[2])).toBe(true)
  })
})

describe('bestTierIndex', () => {
  it('取最高优先级', () => {
    expect(bestTierIndex(L({ section: 'A2', row_rank: 2 }), tiers)).toBe(0)
    expect(bestTierIndex(L({ section: 'SM', row_rank: 1 }), tiers)).toBe(2)
    expect(bestTierIndex(L({ section: 'ZZ', row_rank: 1 }), tiers)).toBe(-1)
  })
})

describe('rankListings', () => {
  const listings = [
    L({ id: 1, section: 'A2', row_label: 'C', row_rank: 3, price: 19000, source_excerpt: 'A2 C 19000' }),
    L({ id: 2, section: 'A2', row_label: 'D', row_rank: 4, price: 17000, source_excerpt: 'A2 D 17000' }),
    L({ id: 3, section: 'B2', row_label: 'B', row_rank: 2, price: 13000 }),
    L({ id: 4, section: 'SM', row_label: 'B', row_rank: 2, price: 6000 }),
    L({ id: 5, section: 'A2', row_label: 'A', row_rank: 1, price: 23000 }),   // 超预算
    L({ id: 6, section: 'R', row_label: 'I', row_rank: 9, price: 2300 }),     // 不匹配任何 tier
  ]

  it('性价比最优：首选 A2 前5排里最便宜（id=2）', () => {
    const r = rankListings(listings, { budget: 20000, tiers })
    expect(r.top.id).toBe(2)
    expect(r.ranked.map((x) => x.id)).toEqual([2, 1, 3, 4])
    expect(r.top.source_excerpt).toBe('A2 D 17000')
  })
  it('超预算进 overBudget，不匹配的排除', () => {
    const r = rankListings(listings, { budget: 20000, tiers })
    expect(r.overBudget.map((x) => x.id)).toContain(5)
    expect(r.ranked.map((x) => x.id)).not.toContain(6)
  })
  it('降预算只剩便宜位', () => {
    const r = rankListings(listings, { budget: 7000, tiers })
    expect(r.top.id).toBe(4)
  })
})

describe('票面档随机报价', () => {
  it('按同票面 event_tiers 补候选区，并可命中任一候选区偏好', () => {
    const [listing] = attachTierCandidates(
      [{ section: null, section_scope: 'face_tier_random', face_price: 1680 }],
      [{ section: '202', face_price: 1680 }, { section: '203', face_price: 1680 }, { section: '215', face_price: 1980 }],
    )
    expect(listing.section_candidates).toEqual(['202', '203'])
    expect(matchTier(listing, { section: '203' })).toBe(true)
    expect(matchTier(listing, { section: '215' })).toBe(false)
  })

  it('没有对应票面档时不猜候选区', () => {
    const [listing] = attachTierCandidates(
      [{ section: null, section_scope: 'face_tier_random', face_price: 1680 }],
      [{ section: '215', face_price: 1980 }],
    )
    expect(listing.section_candidates).toEqual([])
    expect(matchTier(listing, { section: '215' })).toBe(false)
  })
})
