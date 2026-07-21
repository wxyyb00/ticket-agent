import { describe, it, expect } from 'vitest'
import { extractJson } from '../parse.mjs'

describe('extractJson', () => {
  it('直出 JSON', () => {
    expect(extractJson('{"listings":[]}')).toEqual({ listings: [] })
  })
  it('markdown 代码块包裹', () => {
    const s = '好的，结果如下：\n```json\n{"price_tiers":[{"face_price":1855}]}\n```'
    expect(extractJson(s)).toEqual({ price_tiers: [{ face_price: 1855 }] })
  })
  it('前后有闲聊文字', () => {
    const s = '这是解析结果 {"listings":[{"price":4200}]} 以上。'
    expect(extractJson(s)).toEqual({ listings: [{ price: 4200 }] })
  })
  it('无 JSON 返回 null', () => {
    expect(extractJson('抱歉我看不清')).toBe(null)
  })
  it('海报两步结构：legend + price_tiers(含 color)', () => {
    const s = '```json\n' + JSON.stringify({
      legend: [{ color: '青色', face_price: 7900 }, { color: '橙色', face_price: 6500 }],
      price_tiers: [
        { section: 'A2', color: '青色', face_price: 7900, source_excerpt: '青色=7900 THB' },
        { section: 'A1', color: '橙色', face_price: 6500, source_excerpt: 'A1 橙色' },
      ],
    }) + '\n```'
    const out = extractJson(s)
    expect(out.legend).toHaveLength(2)
    expect(out.price_tiers[0]).toMatchObject({ section: 'A2', color: '青色', face_price: 7900 })
  })
})
