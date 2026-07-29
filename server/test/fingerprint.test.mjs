import { describe, it, expect } from 'vitest'
import { fingerprint } from '../lib/fingerprint.mjs'

describe('fingerprint', () => {
  const base = { seller_label: 'PPW', show_date: '8.21', section_type: '内场', section: 'A2', row_label: 'AH', seat_no: null }

  it('同位置不同价格 → 同一指纹（价格不参与）', () => {
    expect(fingerprint({ ...base, price: 18000 })).toBe(fingerprint({ ...base, price: 12000 }))
  })
  it('大小写/空格不影响', () => {
    expect(fingerprint({ ...base, section: 'A2' })).toBe(fingerprint({ ...base, section: ' a2 ' }))
  })
  it('不同日期 → 不同指纹（同座位不同场要分开追踪）', () => {
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, show_date: '8.22' }))
  })
  it('不同分区/不同来源 → 不同指纹', () => {
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, section: 'B2' }))
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, seller_label: 'PPW蓝表' }))
  })
})

describe('随机票面档 fingerprint', () => {
  it('用票面价区分位置身份', () => {
    const random = { seller_label: 'PPW', show_date: '8.8', section: null, row_label: null, section_scope: 'face_tier_random' }
    expect(fingerprint({ ...random, face_price: 1680 }))
      .not.toBe(fingerprint({ ...random, face_price: 1980 }))
  })
})
