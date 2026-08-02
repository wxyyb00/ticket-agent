import { describe, expect, it } from 'vitest'
import { ETA_SECONDS, humanElapsed, progressPct, remainingHint } from '../lib/parseProgress.js'

describe('progressPct', () => {
  it('从 0 开始，随等待时间单调不减', () => {
    expect(progressPct(0, 100)).toBe(0)
    let prev = -1
    for (let s = 0; s <= 600; s += 10) {
      const p = progressPct(s, 100)
      expect(p).toBeGreaterThanOrEqual(prev)
      prev = p
    }
  })

  it('到达预计耗时时封顶 90%，不会提前走满', () => {
    expect(progressPct(50, 100)).toBe(45)
    expect(progressPct(100, 100)).toBe(90)
  })

  // 关键：真实耗时波动极大（同一张图 184s~554s 都出现过）。
  // 进度条走到 100% 却还没结果，用户会以为卡死了。
  it('远超预计也永不到 100%', () => {
    expect(progressPct(1000, 100)).toBeLessThan(100)
    expect(progressPct(100000, 100)).toBeLessThan(100)
    expect(progressPct(1000, 100)).toBeGreaterThan(90)
  })

  it('异常输入不炸也不出界', () => {
    for (const [w, e] of [[-5, 100], [NaN, 100], [10, 0], [10, NaN], [undefined, undefined]]) {
      const p = progressPct(w, e)
      expect(p).toBeGreaterThanOrEqual(0)
      expect(p).toBeLessThanOrEqual(99)
    }
  })
})

describe('humanElapsed', () => {
  it.each([[0, '0 秒'], [45, '45 秒'], [60, '1 分'], [125, '2 分 5 秒']])('%s → %s', (s, want) => {
    expect(humanElapsed(s)).toBe(want)
  })
})

describe('remainingHint', () => {
  it('还有富余时报剩余时间', () => {
    expect(remainingHint(10, 190)).toContain('预计还要')
  })
  it('超出预计后不再报数字（报了也不准，反而失信）', () => {
    const hint = remainingHint(500, 190)
    expect(hint).toContain('比预计久')
    expect(hint).not.toMatch(/\d/)
  })
})

describe('ETA 常量', () => {
  // 单一事实源：海报和报价表都从这里取，别在组件里各写一份
  it('海报比报价表慢（豆包判色 vs qwen 读表）', () => {
    expect(ETA_SECONDS.poster).toBeGreaterThan(ETA_SECONDS.table)
    expect(ETA_SECONDS.table).toBeGreaterThan(0)
  })
})
