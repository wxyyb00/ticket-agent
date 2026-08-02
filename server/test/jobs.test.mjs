import { describe, expect, it } from 'vitest'
import { createJobStore } from '../lib/jobs.mjs'

const T0 = Date.UTC(2026, 7, 1, 3, 0, 0)

describe('后台解析任务登记簿', () => {
  it('新建即 pending，能按 id 取回', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'poster', event_id: 5 }, T0)
    expect(job.status).toBe('pending')
    expect(s.get(job.id, T0)).toMatchObject({ status: 'pending', event_id: 5, kind: 'poster' })
  })

  it('succeed 后带上 result；pending 时不暴露 result 字段', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'poster', event_id: 1 }, T0)
    expect(s.get(job.id, T0).result).toBeUndefined()
    s.succeed(job.id, { tiers: [{ section: 'A1' }] }, T0)
    expect(s.get(job.id, T0)).toMatchObject({ status: 'done', result: { tiers: [{ section: 'A1' }] } })
  })

  it('fail 后带 error 文本和 raw（前端要能显示模型原文帮排查）', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'poster', event_id: 1 }, T0)
    s.fail(job.id, new Error('海报解析失败：上游超时'), '{"bad json', T0)
    const got = s.get(job.id, T0)
    expect(got.status).toBe('failed')
    expect(got.error).toContain('上游超时')
    expect(got.raw).toBe('{"bad json')
  })

  it('已结算的任务不会被二次覆盖（迟到的回调不该改写结果）', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'poster', event_id: 1 }, T0)
    s.succeed(job.id, { tiers: [] }, T0)
    expect(s.fail(job.id, new Error('迟到的失败'), null, T0)).toBeNull()
    expect(s.get(job.id, T0).status).toBe('done')
  })

  it('按场次列任务，最新在前，且不串场', () => {
    const s = createJobStore()
    s.create({ kind: 'poster', event_id: 1 }, T0)
    s.create({ kind: 'poster', event_id: 2 }, T0 + 10)
    s.create({ kind: 'poster', event_id: 1 }, T0 + 20)
    const mine = s.listByEvent(1, T0 + 30)
    expect(mine).toHaveLength(2)
    expect(mine[0].created_at).toBeGreaterThan(mine[1].created_at)
    expect(s.listByEvent(2, T0 + 30)).toHaveLength(1)
  })

  it('结算超过 TTL 后被清掉，内存不会无限涨', () => {
    const s = createJobStore({ ttlMs: 1000 })
    const job = s.create({ kind: 'poster', event_id: 1 }, T0)
    s.succeed(job.id, {}, T0)
    expect(s.get(job.id, T0 + 500)).not.toBeNull()
    expect(s.get(job.id, T0 + 5000)).toBeNull()
    expect(s.size()).toBe(0)
  })

  it('还在 pending 的任务不会被 TTL 清掉（解析可能很久）', () => {
    const s = createJobStore({ ttlMs: 1000 })
    const job = s.create({ kind: 'poster', event_id: 1 }, T0)
    expect(s.get(job.id, T0 + 999_999)).toMatchObject({ status: 'pending' })
  })

  it('取消后 isCancelled 为真，后台据此丢弃结果并清掉已落盘的图', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'table', event_id: 1 }, T0)
    expect(s.isCancelled(job.id)).toBe(false)
    expect(s.cancel(job.id, T0).status).toBe('cancelled')
    expect(s.isCancelled(job.id)).toBe(true)
  })

  it('已结算的任务取消不了（结果已经给用户了，别把状态搅乱）', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'table', event_id: 1 }, T0)
    s.succeed(job.id, { rows: [] }, T0)
    expect(s.cancel(job.id, T0)).toBeNull()
    expect(s.get(job.id, T0).status).toBe('done')
  })

  it('取消后再 succeed 不会把结果塞回去（迟到的模型响应必须作废）', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'table', event_id: 1 }, T0)
    s.cancel(job.id, T0)
    expect(s.succeed(job.id, { rows: [1, 2, 3] }, T0)).toBeNull()
    expect(s.get(job.id, T0).status).toBe('cancelled')
  })

  it('claim 只成功一次——挡住「当次轮询」和「捡回」重复入库同一批报价', () => {
    const s = createJobStore()
    const job = s.create({ kind: 'table', event_id: 1 }, T0)
    expect(s.claim(job.id)).toBe(false)          // 还没出结果，不能领
    s.succeed(job.id, { rows: [1, 2] }, T0)
    expect(s.claim(job.id)).toBe(true)           // 第一个领到
    expect(s.claim(job.id)).toBe(false)          // 第二个领不到
  })

  it('失败/取消的任务领不到（没有可入库的结果）', () => {
    const s = createJobStore()
    const a = s.create({ kind: 'table', event_id: 1 }, T0)
    s.fail(a.id, new Error('x'), null, T0)
    expect(s.claim(a.id)).toBe(false)
    const b = s.create({ kind: 'table', event_id: 1 }, T0)
    s.cancel(b.id, T0)
    expect(s.claim(b.id)).toBe(false)
  })

  it('取不存在的 id 返回 null（路由据此回 404）', () => {
    expect(createJobStore().get('nope', T0)).toBeNull()
  })
})
