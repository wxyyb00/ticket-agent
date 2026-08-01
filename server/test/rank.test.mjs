import { describe, it, expect } from 'vitest'
import { matchTier, bestTierIndex, rankListings, attachTierCandidates, tierLabel } from '../lib/rank.mjs'

// 偏好（真实场馆代码）：第1志愿 A2 前5排 > 第2志愿 B2 前3排 > 第3志愿 SM。预算 20000。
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

  it('性价比最优：第1志愿 A2 前5排里最便宜（id=2）', () => {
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

describe('优先级文案', () => {
  // 原来是「首选/其次/再次/第4选」——「其次」「再次」到第 3 档就分不清谁前谁后。
  // 许愿池是任意长度的有序列表，文案必须自带顺序且能无限延伸。
  it('按序号生成，可无限延伸', () => {
    expect(tierLabel(0)).toBe('第1志愿')
    expect(tierLabel(1)).toBe('第2志愿')
    expect(tierLabel(9)).toBe('第10志愿')
  })
  it('不再出现分不清先后的旧措辞', () => {
    const labels = Array.from({ length: 8 }, (_, i) => tierLabel(i))
    expect(labels.some((l) => /其次|再次/.test(l))).toBe(false)
    expect(new Set(labels).size).toBe(labels.length)   // 每一档文案唯一
  })
})

describe('三种排序模式（志愿永远压过模式）', () => {
  // 同一个志愿（都在 A2）里放几条差异明显的报价
  const L = [
    { id: 1, section: 'A2', row_label: '1', row_rank: 1, price: 12000, status: 'available', note: null },
    { id: 2, section: 'A2', row_label: '3', row_rank: 3, price: 9800, status: 'available', note: '贴小舞台' },
    { id: 3, section: 'A2', row_label: '20', row_rank: 20, price: 6000, status: 'available', note: null },
    { id: 4, section: 'A2', row_label: '15', row_rank: 15, price: 8800, status: 'available', note: '反贴' },
  ]
  const T = [{ section: 'A2' }]
  const ids = (r) => r.ranked.map((x) => x.id)

  it('value（默认）= 售价低优先，与历史行为一致', () => {
    expect(ids(rankListings(L, { tiers: T }))).toEqual([3, 4, 2, 1])
    expect(ids(rankListings(L, { tiers: T, mode: 'value' }))).toEqual([3, 4, 2, 1])
  })

  // 维护者定的语义：前排优先 = 就是要排号靠前，不猜朝向（反贴只在贴舞台优先里生效）
  it('front = 只按排号大小，**不认反贴**', () => {
    expect(ids(rankListings(L, { tiers: T, mode: 'front' }))).toEqual([1, 2, 4, 3])
  })

  // 数据要能区分两种算法：反贴那条排号**更大**。
  // 认反贴 → 它离舞台更近该排前面；不认 → 它排号大该排后面。
  const revCase = [
    { id: 30, section: 'A2', row_label: '15', row_rank: 15, price: 100, status: 'available', note: null },
    { id: 31, section: 'A2', row_label: '20', row_rank: 20, price: 100, status: 'available', note: '反贴' },
  ]

  it('stage 认反贴：反贴的 20 排（离舞台更近）排到普通 15 排前面', () => {
    expect(rankListings(revCase, { tiers: T, mode: 'stage' }).ranked[0].id).toBe(31)
  })

  it('front 不认反贴：就按排号，15 排在 20 排前面', () => {
    expect(rankListings(revCase, { tiers: T, mode: 'front' }).ranked[0].id).toBe(30)
  })

  it('stage = 备注写了贴台的优先', () => {
    expect(ids(rankListings(L, { tiers: T, mode: 'stage' }))[0]).toBe(2)   // 贴小舞台
  })

  it('有柱子遮挡的即便最便宜也不该在 stage 模式冲到最前', () => {
    const withPillar = [...L, { id: 5, section: 'A2', row_label: '2', row_rank: 2, price: 1000, status: 'available', note: '柱子挡' }]
    const r = rankListings(withPillar, { tiers: T, mode: 'stage' })
    expect(r.ranked[r.ranked.length - 1].id).toBe(5)
  })

  it('志愿优先级压过模式：第2志愿的好位置不能越到第1志愿前面', () => {
    const cross = [
      { id: 10, section: 'A2', row_label: '30', row_rank: 30, price: 20000, status: 'available', note: null },
      { id: 11, section: 'B2', row_label: '1', row_rank: 1, price: 100, status: 'available', note: '皇帝位 贴台' },
    ]
    for (const mode of ['value', 'front', 'stage']) {
      expect(rankListings(cross, { tiers: [{ section: 'A2' }, { section: 'B2' }], mode }).ranked[0].id).toBe(10)
    }
  })

  it('排号读不出的沉底，不会被当成第 0 排冲到榜首', () => {
    const unknown = [
      { id: 20, section: 'A2', row_label: '甲', row_rank: null, price: 100, status: 'available', note: null },
      { id: 21, section: 'A2', row_label: '5', row_rank: 5, price: 9999, status: 'available', note: null },
    ]
    expect(ids(rankListings(unknown, { tiers: T, mode: 'front' }))).toEqual([21, 20])
  })

  it('结果里带回位置线索标签，用户能看出系统凭什么这么排', () => {
    const r = rankListings(L, { tiers: T, mode: 'stage' })
    expect(r.ranked.find((x) => x.id === 2).seat_labels).toContain('贴小舞台')
    const rev = r.ranked.find((x) => x.id === 4)
    expect(rev.row_reversed).toBe(true)
    expect(rev.seat_labels.some((l) => l.includes('反贴'))).toBe(true)
  })
})
