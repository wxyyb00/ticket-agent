import { describe, expect, it } from 'vitest'
import { createQuota, dayKey, secondsUntilNextDay } from '../lib/quota.mjs'

// 固定一个时刻当基准，全部用显式 now，避免依赖真实时钟。
const T0 = Date.UTC(2026, 7, 1, 3, 0, 0) // 2026-08-01 11:00 (UTC+8)
const DAY = 24 * 60 * 60 * 1000

describe('quota 跨天', () => {
  it('同一 UTC+8 自然日内 dayKey 相同，跨天后 +1', () => {
    expect(dayKey(T0)).toBe(dayKey(T0 + 3 * 60 * 60 * 1000))
    expect(dayKey(T0 + DAY)).toBe(dayKey(T0) + 1)
  })

  it('secondsUntilNextDay 落在 (0, 一天] 之间', () => {
    const s = secondsUntilNextDay(T0)
    expect(s).toBeGreaterThan(0)
    expect(s).toBeLessThanOrEqual(86_400)
  })
})

describe('每装机每日配额', () => {
  it('用满即拒，并带 429 用的 Retry-After 秒数', () => {
    const q = createQuota({ perInstallDaily: 2, globalDaily: 100 })
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('a', T0).ok).toBe(true)
    const third = q.admit('a', T0)
    expect(third.ok).toBe(false)
    expect(third.code).toBe('install_quota')
    expect(third.retryAfterSec).toBeGreaterThan(0)
  })

  it('装机之间互不影响', () => {
    const q = createQuota({ perInstallDaily: 1, globalDaily: 100 })
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('a', T0).ok).toBe(false)
    expect(q.admit('b', T0).ok).toBe(true)
  })

  it('跨天后额度重置', () => {
    const q = createQuota({ perInstallDaily: 1, globalDaily: 100 })
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('a', T0).ok).toBe(false)
    expect(q.admit('a', T0 + DAY).ok).toBe(true)
  })

  it('没有装机标识直接拒（不给匿名裸调）', () => {
    const q = createQuota({ perInstallDaily: 5, globalDaily: 100 })
    const r = q.admit('', T0)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('no_install_id')
  })
})

describe('全局每日上限（保护 API 账单）', () => {
  it('全局用满时，即便该装机还有余额也拒', () => {
    const q = createQuota({ perInstallDaily: 100, globalDaily: 2 })
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('b', T0).ok).toBe(true)
    const r = q.admit('c', T0)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('global_quota')
  })
})

describe('上游失败退还额度', () => {
  it('refund 后该装机与全局都能再来一次', () => {
    const q = createQuota({ perInstallDaily: 1, globalDaily: 1 })
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('a', T0).ok).toBe(false)
    q.refund('a', T0)
    expect(q.admit('a', T0).ok).toBe(true)
  })

  it('没占过额度时 refund 不会把计数弄成负数', () => {
    const q = createQuota({ perInstallDaily: 1, globalDaily: 1 })
    q.refund('never', T0)
    expect(q.stats(T0).globalUsed).toBe(0)
    expect(q.admit('a', T0).ok).toBe(true)
    expect(q.admit('b', T0).ok).toBe(false) // 全局上限 1，仍然生效
  })
})
