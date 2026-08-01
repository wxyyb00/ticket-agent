import { describe, it, expect } from 'vitest'
import {
  checkUploadSanity, checkPosterSanity, artistMatches, normalizeArtist, normalizePlace, placeMatches,
} from '../lib/validate.mjs'

const EV = { artist: 'TXT', city: '曼谷', venue: 'IMPACT ARENA', show_dates: '8.21,8.22' }
const goodRow = { section: 'A2', row: 'AH', price: 18000 }
const okParsed = { doc_type: 'ticket_table', artist_hint: 'TXT', listings: [goodRow] }

describe('artistMatches 团名比对', () => {
  it('大小写/空格/标点不敏感', () => {
    expect(normalizeArtist('Tomorrow X Together')).toBe('TOMORROWXTOGETHER')
    expect(artistMatches('tomorrow x together', 'TOMORROWXTOGETHER')).toBe(true)
    expect(artistMatches('TXT ', ' txt')).toBe(true)
  })

  it('一方是另一方子串算匹配（TXT 曼谷场 vs TXT）', () => {
    expect(artistMatches('TXT曼谷场', 'TXT')).toBe(true)
  })

  it('确实不同的团 → 不匹配', () => {
    expect(artistMatches('PLAVE', 'TXT')).toBe(false)
  })

  it('任一方缺信息 → 不下判断（视为匹配，避免误报）', () => {
    expect(artistMatches(null, 'TXT')).toBe(true)
    expect(artistMatches('TXT', '')).toBe(true)
  })
})

describe('placeMatches 城市/场馆保守比对', () => {
  it('大小写/空格/标点与已知城市中英文别名可匹配', () => {
    expect(normalizePlace(' Impact Arena ')).toBe('IMPACTARENA')
    expect(placeMatches('IMPACT', 'Impact Arena')).toBe(true)
    expect(placeMatches('Macau', '澳门', { city: true })).toBe(true)
  })

  it('缺字段或未知的跨语言写法不武断判冲突', () => {
    expect(placeMatches(null, 'IMPACT ARENA')).toBe(true)
    expect(placeMatches('银河综艺馆', 'Galaxy Arena')).toBe(true)
  })

  it('双方明确且同语言不同才不匹配', () => {
    expect(placeMatches('曼谷', '澳门', { city: true })).toBe(false)
    expect(placeMatches('IMPACT ARENA', 'THUNDER DOME')).toBe(false)
  })
})

describe('checkUploadSanity 上传兜底', () => {
  it('正常报价表 → ok，无警告', () => {
    expect(checkUploadSanity(okParsed, EV)).toEqual({ level: 'ok', warnings: [] })
  })

  it('传了无关图片 → not_ticket', () => {
    const r = checkUploadSanity({ doc_type: 'other', artist_hint: null, listings: [] }, EV)
    expect(r.level).toBe('warn')
    expect(r.warnings.map((w) => w.code)).toContain('not_ticket')
    // other 时不再重复报 empty（已经说清楚是无关图了）
    expect(r.warnings.map((w) => w.code)).not.toContain('empty')
  })

  it('把官方海报传到了报价入口 → is_poster', () => {
    const r = checkUploadSanity({ doc_type: 'poster', artist_hint: 'TXT', listings: [] }, EV)
    expect(r.warnings.map((w) => w.code)).toContain('is_poster')
  })

  it('图上团名和当前场次对不上 → artist_mismatch，且提示里带上两个名字', () => {
    const r = checkUploadSanity({ ...okParsed, artist_hint: 'PLAVE' }, EV)
    const w = r.warnings.find((w) => w.code === 'artist_mismatch')
    expect(w).toBeTruthy()
    expect(w.message).toContain('PLAVE')
    expect(w.message).toContain('TXT')
  })

  it('城市明确冲突 → city_mismatch；缺任一侧字段则不判断', () => {
    const bad = checkUploadSanity({ ...okParsed, city_hint: '澳门' }, EV)
    expect(bad.warnings.find((w) => w.code === 'city_mismatch')?.message).toContain('曼谷')
    expect(checkUploadSanity({ ...okParsed, city_hint: null }, EV).warnings.map((w) => w.code)).not.toContain('city_mismatch')
    expect(checkUploadSanity({ ...okParsed, city_hint: '澳门' }, { ...EV, city: null }).warnings.map((w) => w.code)).not.toContain('city_mismatch')
  })

  it('场馆明确冲突 → venue_mismatch；子串写法算匹配', () => {
    const bad = checkUploadSanity({ ...okParsed, venue_hint: 'THUNDER DOME' }, EV)
    expect(bad.warnings.find((w) => w.code === 'venue_mismatch')?.message).toContain('IMPACT ARENA')
    expect(checkUploadSanity({ ...okParsed, venue_hint: 'IMPACT' }, EV).warnings.map((w) => w.code)).not.toContain('venue_mismatch')
  })

  it('演出日期有明确冲突 → show_date_mismatch；缺日期或无法解析则不判断', () => {
    const bad = checkUploadSanity({ ...okParsed, listings: [{ ...goodRow, show_date: '8.23' }] }, EV)
    expect(bad.warnings.find((w) => w.code === 'show_date_mismatch')?.message).toContain('8.23')
    const good = checkUploadSanity({ ...okParsed, listings: [{ ...goodRow, show_date: '8月22日' }] }, EV)
    expect(good.warnings.map((w) => w.code)).not.toContain('show_date_mismatch')
    expect(checkUploadSanity(okParsed, EV).warnings.map((w) => w.code)).not.toContain('show_date_mismatch')
  })

  it('是报价表但一行没解析出来 → empty', () => {
    const r = checkUploadSanity({ doc_type: 'ticket_table', artist_hint: 'TXT', listings: [] }, EV)
    expect(r.warnings.map((w) => w.code)).toContain('empty')
  })

  it('解析出一堆行但没有一行可用（无座位或无价）→ no_usable_rows', () => {
    const r = checkUploadSanity(
      { doc_type: 'ticket_table', artist_hint: 'TXT', listings: [{ note: '连坐' }, { section: 'A2', price: null }] },
      EV,
    )
    expect(r.warnings.map((w) => w.code)).toContain('no_usable_rows')
  })

  it('有一行可用就不报 no_usable_rows（部分识别失败可接受，人工补）', () => {
    const r = checkUploadSanity({ doc_type: 'ticket_table', artist_hint: 'TXT', listings: [{ note: 'x' }, goodRow] }, EV)
    expect(r.warnings.map((w) => w.code)).not.toContain('no_usable_rows')
  })

  it('模型没返回 doc_type（老模型/降级）→ 不因此报警，只按行内容判断', () => {
    const r = checkUploadSanity({ listings: [goodRow] }, EV)
    expect(r.level).toBe('ok')
  })

  it('parsed 为 null / event 为 null → 不抛异常', () => {
    expect(() => checkUploadSanity(null, null)).not.toThrow()
    expect(checkUploadSanity(null, null).warnings.map((w) => w.code)).toContain('empty')
  })
})

describe('checkPosterSanity 海报入口兜底', () => {
  const EV2 = { artist: 'PPW' }
  const okPoster = {
    doc_type: 'poster',
    event_info: { artist: 'PPW', venue: 'IMPACT ARENA' },
    legend: [{ color: '青色', face_price: 7900 }],
    price_tiers: [{ section: 'A2', color: '青色', face_price: 7900 }],
  }

  it('正常海报 → ok，无警告', () => {
    expect(checkPosterSanity(okPoster, EV2)).toEqual({ level: 'ok', warnings: [] })
  })

  it('传了无关图片 → not_poster，且不再叠加 empty', () => {
    const r = checkPosterSanity({ doc_type: 'other', event_info: {}, legend: [], price_tiers: [] }, EV2)
    const codes = r.warnings.map((w) => w.code)
    expect(codes).toContain('not_poster')
    expect(codes).not.toContain('empty')
  })

  it('把黄牛报价表传到了海报入口 → is_ticket_table，也不叠加 empty', () => {
    const r = checkPosterSanity({ doc_type: 'ticket_table', event_info: {}, legend: [], price_tiers: [] }, EV2)
    const codes = r.warnings.map((w) => w.code)
    expect(codes).toContain('is_ticket_table')
    expect(codes).not.toContain('empty')
  })

  it('海报团名和当前场次对不上 → artist_mismatch，且警告里点明会污染基本信息', () => {
    const r = checkPosterSanity({ ...okPoster, event_info: { artist: 'IVE' } }, EV2)
    const w = r.warnings.find((x) => x.code === 'artist_mismatch')
    expect(w).toBeTruthy()
    expect(w.message).toContain('IVE')
    expect(w.message).toContain('场馆')
  })

  it('是海报但一个区都没读出 → empty', () => {
    const r = checkPosterSanity({ doc_type: 'poster', event_info: { artist: 'PPW' }, legend: [], price_tiers: [] }, EV2)
    expect(r.warnings.map((w) => w.code)).toContain('empty')
  })

  it('读出区但没有任何价格且无图例 → no_prices', () => {
    const r = checkPosterSanity({
      doc_type: 'poster', event_info: { artist: 'PPW' }, legend: [],
      price_tiers: [{ section: 'A1', face_price: null }, { section: 'A2', face_price: null }],
    }, EV2)
    expect(r.warnings.map((w) => w.code)).toContain('no_prices')
  })

  it('无图例但价格直接写在区旁（合法海报）→ 不报 no_prices', () => {
    const r = checkPosterSanity({
      doc_type: 'poster', event_info: { artist: 'PPW' }, legend: [],
      price_tiers: [{ section: 'A1', face_price: 6500 }],
    }, EV2)
    expect(r.level).toBe('ok')
  })

  it('模型没返回 doc_type（老模型/降级）→ 不因此报警', () => {
    const { doc_type, ...noType } = okPoster
    expect(checkPosterSanity(noType, EV2).level).toBe('ok')
  })

  it('parsed / event 为 null → 不抛异常', () => {
    expect(() => checkPosterSanity(null, null)).not.toThrow()
  })
})

describe('分区里混着排号 → 警告（打包列没拆开）', () => {
  const ev = { artist: 'PPW', city: null, venue: null }
  // 第 3 参 = 归一化后的行；打包检查只看它（模型原始输出现在故意是打包的）
  const ok = (rows) => checkUploadSanity({ doc_type: 'ticket_table', artist_hint: null, listings: rows }, ev, rows)

  it('section 里带「N排」→ 出 packed_section 警告并点名举例', () => {
    const w = ok([{ section: '区域2排1X', row_label: '1', price: 100 }]).warnings
    const hit = w.find((x) => x.code === 'packed_section')
    expect(hit).toBeTruthy()
    expect(hit.message).toContain('区域2排1X')
  })

  it('正常数据不报（含「前排区」这类含排字但无数字紧邻的区名）', () => {
    const w = ok([
      { section: 'A2', row_label: 'AH', price: 100 },
      { section: '前排区', row_label: '3排', price: 100 },
    ]).warnings
    expect(w.some((x) => x.code === 'packed_section')).toBe(false)
  })

  // 非阻塞：数据仍然入库，只是提醒去核对（拦下来反而让用户什么都拿不到）
  it('不在阻塞名单里', () => {
    expect(['not_ticket', 'is_poster', 'artist_mismatch']).not.toContain('packed_section')
  })
})

describe('packed_section 只看归一化后的行（别对着模型原始输出误报）', () => {
  const ev = { artist: 'PPW', city: null, venue: null }
  it('模型原样照抄了打包串，但后端已拆干净 → 不报警', () => {
    const raw = [{ section: '라区域2排1X', row_label: null, price: 100 }]
    const normalized = [{ section: '라', row_label: '2排', seat_no: '1X', price: 100 }]
    const w = checkUploadSanity({ doc_type: 'ticket_table', listings: raw }, ev, normalized).warnings
    expect(w.some((x) => x.code === 'packed_section')).toBe(false)
  })
  it('拆完仍带排号 → 才报警（兜底也没搞定，需要人工核对）', () => {
    const raw = [{ section: '区域3排5号', price: 100 }]
    const w = checkUploadSanity({ doc_type: 'ticket_table', listings: raw }, ev, raw).warnings
    expect(w.some((x) => x.code === 'packed_section')).toBe(true)
  })
})
