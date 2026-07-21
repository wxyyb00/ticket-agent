import { describe, it, expect } from 'vitest'
import { attachFace } from '../lib/markup.mjs'

describe('attachFace 加价倍数', () => {
  const faces = new Map([['A2', 7900], ['SM', 4000]])

  it('票面当地币种 × 汇率折人民币后算倍数（THB fx=0.21）', () => {
    // A2 票面 7900 THB × 0.21 = 1659 CNY；黄牛 18000 CNY → 18000/1659 ≈ 10.85
    const out = attachFace({ section: 'A2', price: 18000 }, faces, 0.21)
    expect(out.face_price).toBe(7900)
    expect(out.face_cny).toBe(Math.round(7900 * 0.21)) // 1659
    expect(out.markup).toBe(Math.round((18000 / (7900 * 0.21)) * 100) / 100)
    expect(out.markup).toBeGreaterThan(10)
  })

  it('该行自带 face_price 优先于 event_tiers 查表', () => {
    const out = attachFace({ section: 'A2', price: 10000, face_price: 5000 }, faces, 0.21)
    expect(out.face_price).toBe(5000) // 用行内 5000，而非表里的 7900
  })

  it('section 大小写/空格不敏感，可命中查表', () => {
    const out = attachFace({ section: ' a2 ', price: 3318 }, faces, 0.21)
    expect(out.face_cny).toBe(1659)
    expect(out.markup).toBe(2) // 3318 / 1659 = 2.0
  })

  it('CNY 场（fx=1）：倍数直接按原价比', () => {
    const out = attachFace({ section: 'X', price: 4200, face_price: 1855 }, null, 1)
    expect(out.face_cny).toBe(1855)
    expect(out.markup).toBe(Math.round((4200 / 1855) * 100) / 100) // 2.26
  })

  it('无原价（查不到且行内无）→ 原样返回，不加 markup', () => {
    const out = attachFace({ section: 'ZZ', price: 9999 }, faces, 0.21)
    expect(out.markup).toBeUndefined()
    expect(out.face_cny).toBeUndefined()
  })

  it('无售价 → 不算（原样返回）', () => {
    const out = attachFace({ section: 'A2', price: null }, faces, 0.21)
    expect(out.markup).toBeUndefined()
  })
})
