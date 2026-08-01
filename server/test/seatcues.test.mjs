import { describe, expect, it } from 'vitest'
import { rowRankOf, readSeatCues } from '../lib/seatcues.mjs'

describe('readSeatCues 贴台线索', () => {
  it.each([
    ['贴小舞台', '贴小舞台'],
    ['第一排皇帝位', '皇帝位'],
    ['贴台连坐', '贴舞台'],
    ['正对舞台', '正对舞台'],
  ])('「%s」→ 认出 %s 且加分', (note, label) => {
    const c = readSeatCues(note)
    expect(c.labels).toContain(label)
    expect(c.stageScore).toBeGreaterThan(0)
  })

  // 顺序由维护者按实际观演体验定：小舞台/延伸台是次舞台，贴它不如正对主舞台
  it('位置好坏排序：皇帝位 > 正对 > 贴台 > 贴小舞台', () => {
    const s = (n) => readSeatCues(n).stageScore
    expect(s('皇帝位')).toBeGreaterThan(s('正对舞台'))
    expect(s('正对舞台')).toBeGreaterThan(s('贴台'))
    expect(s('贴台')).toBeGreaterThan(s('贴小舞台'))
    expect(s('贴小舞台')).toBeGreaterThan(0)
  })

  it('没写「反贴」就是常规朝向：排号越小越靠前', () => {
    expect(readSeatCues('贴台 连坐').rowReversed).toBe(false)
    expect(readSeatCues('皇帝位').rowReversed).toBe(false)
    expect(rowRankOf({ row_rank: 2, note: '贴台' }, { reversed: true })).toBe(2)   // 不取负
  })

  it('没备注 / 无关备注 → 不加不减', () => {
    expect(readSeatCues(null).stageScore).toBe(0)
    expect(readSeatCues('').stageScore).toBe(0)
    expect(readSeatCues('可小刀 秒').stageScore).toBe(0)
  })
})

describe('减分项', () => {
  it('柱子/遮挡要扣分，别让便宜掩盖看不见', () => {
    const c = readSeatCues('便宜出 柱子挡一点')
    expect(c.stageScore).toBeLessThan(0)
    expect(c.labels.some((l) => l.includes('遮挡'))).toBe(true)
  })

  it('贴台但有柱子 → 净分被拉下来（不该还排在纯好位前面）', () => {
    expect(readSeatCues('贴小舞台 但有柱子').stageScore)
      .toBeLessThan(readSeatCues('贴小舞台').stageScore)
  })
})

describe('反贴：排号方向反转（最要紧的一条）', () => {
  it.each(['反贴', '反向贴', '倒贴', '这个区是反着贴的'])('「%s」→ rowReversed', (note) => {
    expect(readSeatCues(note).rowReversed).toBe(true)
  })

  it('必须在 labels 里显式标出来，让用户能一眼否决（只是惯例、不是铁律）', () => {
    expect(readSeatCues('反贴').labels.some((l) => l.includes('反贴'))).toBe(true)
  })

  it('普通区：排号小 = 更靠前', () => {
    expect(rowRankOf({ row_rank: 1, note: null }, { reversed: true }))
      .toBeLessThan(rowRankOf({ row_rank: 10, note: null }, { reversed: true }))
  })

  // 只在「贴舞台优先」模式（reversed:true）生效
  it('反贴区 + reversed：排号大 = 更靠前（方向反过来）', () => {
    expect(rowRankOf({ row_rank: 12, note: '反贴' }, { reversed: true }))
      .toBeLessThan(rowRankOf({ row_rank: 1, note: '反贴' }, { reversed: true }))
  })

  // ⚠️ 维护者定的语义：前排优先 = 就是要排号靠前，不猜朝向
  it('不传 reversed（前排优先）→ 反贴不生效，仍按排号大小', () => {
    expect(rowRankOf({ row_rank: 12, note: '反贴' })).toBe(12)
    expect(rowRankOf({ row_rank: 1, note: '反贴' }))
      .toBeLessThan(rowRankOf({ row_rank: 12, note: '反贴' }))
  })

  it('读不出排号 → null（调用方自行决定怎么摆，别当成第 0 排）', () => {
    expect(rowRankOf({ row_rank: null, note: '贴台' })).toBeNull()
    expect(rowRankOf({})).toBeNull()
  })
})

describe('「前N排随机」按最坏情况排（别替黄牛承诺第一排）', () => {
  // 真实数据：这三条的 row_rank 全是 1，只看它前排优先分不出好坏
  const mk = (row_label) => ({ row_label, row_rank: 1, note: null })

  it('第一排随机 优于 前三排随机 优于 前五排随机', () => {
    expect(rowRankOf(mk('第一排随机'))).toBeLessThan(rowRankOf(mk('前三排随机')))
    expect(rowRankOf(mk('前三排随机'))).toBeLessThan(rowRankOf(mk('前五排随机')))
  })

  it('确定排号不受影响', () => {
    expect(rowRankOf({ row_label: '3', row_rank: 3, note: null })).toBe(3)
  })

  it('字母排回落到 row_rank（parseRowRange 给不出范围）', () => {
    expect(rowRankOf({ row_label: 'AA', row_rank: 27, note: null })).toBe(27)
  })

  it('反贴 + 前N排 + reversed：仍然按最坏情况取负', () => {
    expect(rowRankOf({ row_label: '前五排', row_rank: 1, note: '反贴' }, { reversed: true })).toBe(-5)
  })
})
