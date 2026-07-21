import { describe, it, expect } from 'vitest'
import { tokenFor, checkToken, parseCookie, createRateLimiter } from '../lib/auth.mjs'

describe('tokenFor / checkToken 口令令牌', () => {
  it('同口令同 salt → 令牌稳定', () => {
    expect(tokenFor('hunter2', 's')).toBe(tokenFor('hunter2', 's'))
    expect(tokenFor('hunter2', 's')).toMatch(/^[0-9a-f]{64}$/)
  })

  it('口令不同 / salt 不同 → 令牌不同', () => {
    expect(tokenFor('hunter2', 's')).not.toBe(tokenFor('hunter3', 's'))
    expect(tokenFor('hunter2', 's')).not.toBe(tokenFor('hunter2', 't'))
  })

  it('对的令牌通过，错的/长度不等/非字符串一律不通过', () => {
    const good = tokenFor('hunter2', 's')
    expect(checkToken(good, good)).toBe(true)
    expect(checkToken(tokenFor('wrong', 's'), good)).toBe(false)
    expect(checkToken('abc', good)).toBe(false)   // 长度不等，不能抛
    expect(checkToken(undefined, good)).toBe(false)
    expect(checkToken(good, undefined)).toBe(false)
  })
})

describe('parseCookie', () => {
  it('解多个 cookie，去空格', () => {
    expect(parseCookie('a=1; ta_auth=deadbeef; b=2')).toEqual({ a: '1', ta_auth: 'deadbeef', b: '2' })
  })

  it('无 header / 空串 / 畸形片段 → 不抛，返回能解的部分', () => {
    expect(parseCookie(undefined)).toEqual({})
    expect(parseCookie('')).toEqual({})
    expect(parseCookie('novalue; =orphan; ok=1')).toEqual({ ok: '1' })
  })

  it('值为空字符串也保留', () => {
    expect(parseCookie('ta_auth=')).toEqual({ ta_auth: '' })
  })
})

describe('createRateLimiter 登录失败限速', () => {
  it('窗口内失败超过 max 次 → blocked', () => {
    const rl = createRateLimiter({ max: 5, windowMs: 60_000 })
    const t = 1_000_000
    for (let i = 0; i < 5; i++) expect(rl.fail('ip1', t + i)).toBe(false) // 第 1..5 次不算超
    expect(rl.fail('ip1', t + 6)).toBe(true)                              // 第 6 次超限
    expect(rl.blocked('ip1', t + 7)).toBe(true)
  })

  it('窗口滑过后自动放行；不同 IP 互不影响；成功登录可 reset', () => {
    const rl = createRateLimiter({ max: 2, windowMs: 1000 })
    const t = 5_000_000
    rl.fail('ip1', t); rl.fail('ip1', t); rl.fail('ip1', t)
    expect(rl.blocked('ip1', t)).toBe(true)
    expect(rl.blocked('ip1', t + 2000)).toBe(false)  // 旧记录过期
    expect(rl.blocked('ip2', t)).toBe(false)         // 另一个 IP 不受连累
    rl.fail('ip3', t); rl.fail('ip3', t); rl.fail('ip3', t)
    rl.reset('ip3')
    expect(rl.blocked('ip3', t)).toBe(false)
  })
})
