import { describe, it, expect } from 'vitest'
import { extractJson, salvageJson, finalizeParsedListings } from '../parse.mjs'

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

describe('salvageJson 大表截断救援', () => {
  it('完整 JSON → partial:false，原样返回', () => {
    const r = salvageJson('{"seller_label":"PPW","listings":[{"section":"A2","price":12500}]}')
    expect(r.partial).toBe(false)
    expect(r.value.listings).toHaveLength(1)
    expect(r.value.seller_label).toBe('PPW')
  })

  it('尾逗号(模型偶发 ,] / ,}) → 容忍解析，partial:false', () => {
    const r = salvageJson('{"listings":[{"price":1},{"price":2},]}')
    expect(r.partial).toBe(false)
    expect(r.value.listings).toHaveLength(2)
  })

  it('数组中途被截断 → 救回前面已完整的行，标 partial:true', () => {
    // 3 行里第 3 行写到一半就断了（没有闭合括号）——典型的 max_tokens 截断
    const truncated = '{"seller_label":"GMMTV澳门","listings":['
      + '{"section":"102","row":"N","price":2000},'
      + '{"section":"102","row":"Q","price":2000},'
      + '{"section":"101","row":"R","pri'
    const r = salvageJson(truncated)
    expect(r.partial).toBe(true)
    expect(r.value.listings).toHaveLength(2)                 // 只救回完整的前 2 行
    expect(r.value.seller_label).toBe('GMMTV澳门')            // preamble 字段保住
    expect(r.value.listings[1]).toMatchObject({ section: '102', row: 'Q', price: 2000 })
  })

  it('截断发生在第一行内部（一条完整的都没有）→ value:null，交上层重试', () => {
    const r = salvageJson('{"listings":[{"section":"102","ro')
    expect(r.value).toBe(null)
    expect(r.partial).toBe(false)
  })

  it('海报 price_tiers 截断同样能救回', () => {
    const r = salvageJson('{"legend":[],"price_tiers":[{"section":"A2","face_price":7900},{"section":"A1","fac')
    expect(r.partial).toBe(true)
    expect(r.value.price_tiers).toHaveLength(1)
    expect(r.value.price_tiers[0]).toMatchObject({ section: 'A2', face_price: 7900 })
  })

  it('纯废话 → value:null', () => {
    expect(salvageJson('抱歉我看不清').value).toBe(null)
  })
})

describe('finalizeParsedListings sanity 字段接线', () => {
  it('透传类型、艺人、城市、场馆，并保留缺字段为 null', () => {
    const out = finalizeParsedListings({
      doc_type: 'ticket_table', artist_hint: 'GMMTV', city_hint: '澳门', venue_hint: '银河综艺馆',
      listings: [{ section: 'A2', price: 1600 }],
    })
    expect(out).toMatchObject({
      doc_type: 'ticket_table', artist_hint: 'GMMTV', city_hint: '澳门', venue_hint: '银河综艺馆', partial: false,
    })
    expect(finalizeParsedListings({ listings: [] })).toMatchObject({
      doc_type: null, artist_hint: null, city_hint: null, venue_hint: null,
    })
  })
})
