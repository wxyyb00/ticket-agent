import { describe, expect, it } from 'vitest'
import {
  normalizeListing,
  normalizeSection,
  reliableFacePrice,
  sanitizeListingFacePrice,
} from '../lib/normalize.mjs'
import { autoSeedFaces, compareFaces } from '../lib/facecheck.mjs'

const listing = (section, facePrice, price, sourceExcerpt) => ({
  id: 1,
  upload_id: 1,
  section,
  face_price: facePrice,
  price,
  seller_label: '测试表',
  source_excerpt: sourceExcerpt,
})

describe('单一售价不得冒充票面原价', () => {
  it('模型把唯一售价复制到 price/face_price 时清空 face_price', () => {
    const row = listing('202区', 1600, 1600, '8月8日 202区 D行 1600 4')
    expect(reliableFacePrice(row)).toBe(null)
    expect(sanitizeListingFacePrice(row)).toMatchObject({ price: 1600, face_price: null })
    expect(normalizeListing(row)).toMatchObject({ price: 1600, face_price: null })
  })

  it('明确写出原价证据时，即使售价相同也保留', () => {
    const row = listing('202区', 680, 680, '202区 原价680 售价680')
    expect(reliableFacePrice(row)).toBe(680)
  })

  it('原价和售价是两个不同金额时照常保留', () => {
    const row = listing('202区', 680, 1600, '202区 票面680 售价1600')
    expect(reliableFacePrice(row)).toBe(680)
  })

  it('可疑原价不进入截图校对，**也绝不被当成原价写进档位**', () => {
    const rows = [
      listing('202区', 1600, 1600, '8月8日 202区 D行 1600 4'),
      listing('202区', 1600, 1600, '8月8日 202区 E行 1600 2'),
    ]
    expect(compareFaces(rows, [])).toEqual([])
    // 该区仍会被建成**空档**（这样用户能在概览页直接补价，不必手敲区号），
    // 但那个可疑的 1600 **一分钱都不能**被写进 face_price —— 这才是这条护栏保的东西。
    const seeds = autoSeedFaces(rows, [])
    expect(seeds).toEqual([{ section: '202', face_price: null, votes: 0 }])
    expect(seeds.every((s) => s.face_price == null)).toBe(true)
  })
})

describe('纯数字区号归一化', () => {
  it('202区/215區 归一为纯数字，中文区名保持原样', () => {
    expect(normalizeSection('202区')).toBe('202')
    expect(normalizeSection('215區')).toBe('215')
    expect(normalizeSection('202')).toBe('202')
    expect(normalizeSection('内场1区')).toBe('内场1区')
    expect(normalizeSection('山顶区')).toBe('山顶区')
  })

  it('face-check 比较前归一化，202区 能命中已有 202 档位', () => {
    const rows = [listing('202区', 680, 1600, '202区 原价680 售价1600')]
    expect(compareFaces(rows, [{ section: '202', face_price: 680 }])).toEqual([])
  })
})
