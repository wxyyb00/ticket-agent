import { describe, it, expect } from 'vitest'
import { computeEventInfoFill, FX_DEFAULT, isCurrencyCode } from '../lib/eventinfo.mjs'

describe('computeEventInfoFill 海报补全空白基本信息', () => {
  it('只填空白列，不覆盖用户已填', () => {
    const ev = { artist: 'PPW', tour_name: '', city: '我填的城市', venue: null, show_dates: '', face_currency: '', face_fx_to_cny: 1 }
    const info = { artist: '海报PPW', tour_name: 'SPACE ODYSSEY', city: '曼谷', venue: 'IMPACT ARENA', show_dates: '8.21,8.22', face_currency: 'THB' }
    const patch = computeEventInfoFill(ev, info)
    expect(patch.tour_name).toBe('SPACE ODYSSEY')
    expect(patch.venue).toBe('IMPACT ARENA')
    expect(patch.show_dates).toBe('8.21,8.22')
    expect(patch.city).toBeUndefined()       // 用户已填 → 不覆盖
    expect(patch).not.toHaveProperty('artist') // artist 不在可填列
  })

  it('补上已知币种 THB 且汇率还是默认 1 → 顺带填默认汇率 0.21', () => {
    const ev = { city: '曼谷', face_currency: '', face_fx_to_cny: 1 }
    const patch = computeEventInfoFill(ev, { face_currency: 'THB' })
    expect(patch.face_currency).toBe('THB')
    expect(patch.face_fx_to_cny).toBe(FX_DEFAULT.THB) // 0.21
  })

  it('用户已设过非默认汇率 → 不改汇率', () => {
    const ev = { face_currency: '', face_fx_to_cny: 0.3 }
    const patch = computeEventInfoFill(ev, { face_currency: 'THB' })
    expect(patch.face_currency).toBe('THB')
    expect(patch).not.toHaveProperty('face_fx_to_cny')
  })

  it('币种已填 → 完全不动币种/汇率', () => {
    const ev = { face_currency: 'KRW', face_fx_to_cny: 1 }
    const patch = computeEventInfoFill(ev, { face_currency: 'THB' })
    expect(patch).not.toHaveProperty('face_currency')
    expect(patch).not.toHaveProperty('face_fx_to_cny')
  })

  it('info 空 / 无海报信息 → 空 patch', () => {
    expect(computeEventInfoFill({ city: '' }, {})).toEqual({})
    expect(computeEventInfoFill({ city: '' }, null)).toEqual({})
  })
})

describe('FX_DEFAULT 票面币种默认汇率', () => {
  it('含常见币种默认汇率（港币/澳门币/日元/美元/欧元）', () => {
    for (const c of ['CNY', 'THB', 'KRW', 'HKD', 'MOP', 'JPY', 'USD', 'EUR']) {
      expect(typeof FX_DEFAULT[c]).toBe('number')
    }
    expect(FX_DEFAULT.CNY).toBe(1)
    expect(FX_DEFAULT.HKD).toBeGreaterThan(0)
  })
})

describe('isCurrencyCode', () => {
  it('accepts only codes from the currency single source of truth', () => {
    expect(isCurrencyCode('THB')).toBe(true)
    expect(isCurrencyCode('other')).toBe(true)
    expect(isCurrencyCode('')).toBe(false)
    expect(isCurrencyCode('RMB')).toBe(false)
  })
})
