import { describe, it, expect } from 'vitest'
import {
  toNumber, normalizeSection, splitSections, inferSectionType, rowToRank, parseRowRange,
  normalizeDate, parsePrice, normalizeListing, positionKey, isRandomSection, repairFloorSection, unpackSeatText,
} from '../lib/normalize.mjs'

describe('toNumber', () => {
  it('阿拉伯与中文数字', () => {
    expect(toNumber('3')).toBe(3)
    expect(toNumber('三')).toBe(3)
    expect(toNumber('十五')).toBe(15)
    expect(toNumber('二十三')).toBe(23)
    expect(toNumber('')).toBe(null)
  })
})

describe('normalizeSection', () => {
  it('分区代码统一大写去空格', () => {
    expect(normalizeSection('a2')).toBe('A2')
    expect(normalizeSection(' SM ')).toBe('SM')
    expect(normalizeSection('B2')).toBe('B2')
    expect(normalizeSection('内场1区')).toBe('内场1区')
    expect(normalizeSection('')).toBe(null)
  })

  // 真实事故：PPW 一场里模型对同一个区两种写法并存（A4 / A4区），
  // 带后缀的 13 条在 attachFace 精确查 event_tiers 时全部查不到原价。
  it('剥掉区代码的中文量词后缀（A1区 → A1）', () => {
    expect(normalizeSection('A1区')).toBe('A1')
    expect(normalizeSection('A4区')).toBe('A4')
    expect(normalizeSection('C2區')).toBe('C2')      // 繁体
    expect(normalizeSection('a3 区')).toBe('A3')     // 小写 + 中间空格
    expect(normalizeSection('SM区')).toBe('SM')      // 无数字的字母代码
  })

  it('本身就是中文区名的不动', () => {
    expect(normalizeSection('内场1区')).toBe('内场1区')
    expect(normalizeSection('山顶区')).toBe('山顶区')
    expect(normalizeSection('看台区')).toBe('看台区')
  })
})

describe('repairFloorSection', () => {
  it('楼层列 + 位置列中的区排 → 提取真实区和排', () => {
    expect(repairFloorSection('1F', 'C2区1排')).toEqual({ section: 'C2', row_label: '1排', floor: '1F' })
    expect(normalizeListing({ section: '2F', row: 'C3区10排', price: 3300 })).toMatchObject({ section: 'C3', row_label: '10排', row_rank: 10, note: '楼层 2F' })
    expect(normalizeListing({ section: 'FLOOR', row: 'T1区1排', price: 10800 }).section).toBe('T1')
  })
  it('不满足明确区排格式时不猜', () => {
    expect(repairFloorSection('1F', 'AH')).toEqual({ section: '1F', row_label: 'AH', floor: null })
    expect(normalizeListing({ section: '1F', row: 'AH', price: 4300 })).toMatchObject({ section: '1F', row_label: 'AH' })
  })
})

describe('inferSectionType', () => {
  it('由代码推断区域类别', () => {
    expect(inferSectionType('A2')).toBe('内场')
    expect(inferSectionType('B1')).toBe('内场')
    expect(inferSectionType('SM')).toBe('看台')
    expect(inferSectionType('R')).toBe('三层')
    expect(inferSectionType('FF')).toBe('内场')
  })
})

describe('rowToRank', () => {
  it('数字/单字母/双字母/中文排', () => {
    expect(rowToRank('3')).toBe(3)
    expect(rowToRank('A')).toBe(1)
    expect(rowToRank('E')).toBe(5)
    expect(rowToRank('AA')).toBe(27)     // (1*26)+1
    expect(rowToRank('AH')).toBe(34)     // (1*26)+8
    expect(rowToRank('BG')).toBe(59)     // (2*26)+7
    expect(rowToRank('前5排')).toBe(1)   // 前5排取起始名次
    expect(rowToRank('随机')).toBe(null)
  })
  it('双字母排单调递增（可比较靠前程度）', () => {
    expect(rowToRank('AH') < rowToRank('AN')).toBe(true)
    expect(rowToRank('AO') < rowToRank('BA')).toBe(true)
  })
})

describe('parseRowRange', () => {
  it('前N排 / 区间 / 单排', () => {
    expect(parseRowRange('前5排')).toEqual({ row_from: 1, row_to: 5 })
    expect(parseRowRange('1-5排')).toEqual({ row_from: 1, row_to: 5 })
    expect(parseRowRange('第3排')).toEqual({ row_from: 3, row_to: 3 })
  })
})

describe('normalizeDate', () => {
  it('多种日期写法归一', () => {
    expect(normalizeDate('8月21日')).toBe('8.21')
    expect(normalizeDate('8.22')).toBe('8.22')
    expect(normalizeDate('8/23')).toBe('8.23')
    expect(normalizeDate('2026-08-21')).toBe('8.21')
  })
  it('无分隔的 YYYYMMDD 也归一（否则同一天裂成两个日期）', () => {
    expect(normalizeDate('20260808')).toBe('8.8')
    expect(normalizeDate('20260821')).toBe('8.21')
    expect(normalizeDate('20260808')).toBe(normalizeDate('8.8'))   // 和 "8.8" 归到同一个
  })
})

describe('parsePrice', () => {
  it('多种写法 + 售罄判空', () => {
    expect(parsePrice('¥4200')).toBe(4200)
    expect(parsePrice('12,500')).toBe(12500)
    expect(parsePrice('4.2k')).toBe(4200)
    expect(parsePrice('sold')).toBe(null)
    expect(parsePrice('已出')).toBe(null)
  })
})

describe('positionKey', () => {
  it('跨表聚合:同 日期+区+排 → 同键(不含卖家/价格)', () => {
    const a = { show_date: '8.21', section: 'A2', row_label: 'AH', seller_label: 'PPW粉', price: 18000 }
    const b = { show_date: '8.21', section: 'a2', row_label: ' ah ', seller_label: 'PPW蓝', price: 15000 }
    expect(positionKey(a)).toBe(positionKey(b))
  })
  it('不同排/不同场 → 不同键', () => {
    const base = { show_date: '8.21', section: 'A2', row_label: 'AH' }
    expect(positionKey(base)).not.toBe(positionKey({ ...base, row_label: 'AN' }))
    expect(positionKey(base)).not.toBe(positionKey({ ...base, show_date: '8.22' }))
  })
  it('随机票面档按 face_price 分开关注和聚合', () => {
    const random = { show_date: '8.8', section: null, row_label: null, section_scope: 'face_tier_random' }
    expect(positionKey({ ...random, face_price: 1680 }))
      .not.toBe(positionKey({ ...random, face_price: 1980 }))
  })

})

describe('normalizeListing', () => {
  it('真实泰国黄牛表一行（含票面/售价/日期/字母排/备注）', () => {
    const out = normalizeListing({
      show_date: '8月21日', section: 'a2', row: 'AH', seat_no: '1X',
      face_price: '7900', price: '18000', note: '反贴第一排',
      source_excerpt: '8.21 A2 AH 1X 18000',
    })
    expect(out).toMatchObject({
      show_date: '8.21', section: 'A2', section_type: '内场',
      row_label: 'AH', row_rank: 34, price: 18000, face_price: 7900,
      currency: 'CNY', status: 'available', note: '反贴第一排',
    })
  })
  it('售价 sold → 状态售罄、价格空', () => {
    const out = normalizeListing({ section: 'A2', row: 'AC', price: 'sold' })
    expect(out.status).toBe('sold')
    expect(out.price).toBe(null)
  })
  it('区域 N/A 是票面档随机，不是具体分区或普通缺失', () => {
    expect(isRandomSection('N/A')).toBe(true)
    expect(isRandomSection('随机')).toBe(true)
    expect(isRandomSection(null)).toBe(false)
    const out = normalizeListing({ section: 'N/A', face_price: 1680, price: 1600 })
    expect(out).toMatchObject({
      section: null, section_scope: 'face_tier_random', face_price: 1680, price: 1600,
    })
  })

})

describe('splitSections 复合 section 兜底拆分', () => {
  it('逗号/顿号/斜杠/分号/空格枚举都能拆', () => {
    expect(splitSections('F2,F7')).toEqual(['F2', 'F7'])
    expect(splitSections('F2、F7')).toEqual(['F2', 'F7'])
    expect(splitSections('F2/F7')).toEqual(['F2', 'F7'])
    expect(splitSections('F2; F7')).toEqual(['F2', 'F7'])
    expect(splitSections('F2 F7')).toEqual(['F2', 'F7'])
  })

  it('范围写法展开（qwen3-vl-plus 实际输出的格式）', () => {
    expect(splitSections('F1-F8')).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8'])
    expect(splitSections('101-105')).toEqual(['101', '102', '103', '104', '105'])
  })

  it('范围保留零填充宽度：T01-T04 → T01..T04，不是 T1', () => {
    expect(splitSections('T01-T04')).toEqual(['T01', 'T02', 'T03', 'T04'])
  })

  it('混合枚举 + 多个范围（真实 VIP 那条）', () => {
    expect(splitSections('F1-F3, F10-F11, F17')).toEqual(['F1', 'F2', 'F3', 'F10', 'F11', 'F17'])
  })

  it('跨前缀范围不猜（A1-B5 语义不明）→ 原样保留一条', () => {
    expect(splitSections('A1-B5')).toEqual(['A1-B5'])
  })

  it('超长范围不展开（防炸库）', () => {
    expect(splitSections('1-99999')).toEqual(['1-99999'])
  })

  it('剥掉括号里的说明文字', () => {
    expect(splitSections('T07, T12 (marked with pink lines)')).toEqual(['T07', 'T12'])
    expect(splitSections('A2（贴台）')).toEqual(['A2'])
  })

  it('单个区向后兼容，且照常大写归一', () => {
    expect(splitSections('a2')).toEqual(['A2'])
    expect(splitSections(' SM ')).toEqual(['SM'])
  })

  it('去重，保持出现顺序', () => {
    expect(splitSections('F2,F7,F2')).toEqual(['F2', 'F7'])
    expect(splitSections('F1-F3,F2')).toEqual(['F1', 'F2', 'F3'])
  })

  it('空 / null / 纯分隔符 → 空数组', () => {
    expect(splitSections('')).toEqual([])
    expect(splitSections(null)).toEqual([])
    expect(splitSections(undefined)).toEqual([])
    expect(splitSections(' , , ')).toEqual([])
  })

  it('中文区名不被空格误拆', () => {
    expect(splitSections('内场1区')).toEqual(['内场1区'])
  })
})

describe('字母排名次（表格列号那套：A<B<…<Z<AA<AB<…<BA）', () => {
  it.each([['A', 1], ['B', 2], ['Z', 26], ['AA', 27], ['AB', 28], ['AZ', 52], ['BA', 53], ['BB', 54], ['AAA', 703]])
    ('%s → %i', (raw, want) => { expect(rowToRank(raw)).toBe(want) })

  it('严格单调：A < B < … < Z < AA < AB < … < BA', () => {
    const seq = ['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'BB']
    const ranks = seq.map(rowToRank)
    for (let i = 1; i < ranks.length; i++) expect(ranks[i]).toBeGreaterThan(ranks[i - 1])
  })

  // 真实数据里有 "BF排1x"：BF 是排、1x 是座位号。
  // 早前会走 parseRowRange 把座位号 1 当排号 → 把最后几排读成第 1 排（前排优先会彻底排反）。
  it('"BF排1x" 读成 BF 排，不是第 1 排', () => {
    expect(rowToRank('BF排1x')).toBe(rowToRank('BF'))
    expect(rowToRank('BF排1x')).not.toBe(1)
  })

  it('数字排和中文排照旧', () => {
    expect(rowToRank('3')).toBe(3)
    expect(rowToRank('第3排')).toBe(3)
    expect(rowToRank('前5排')).toBe(1)
  })

  it('读不出的仍返回 null（调用方会让它沉底，不当第 0 排）', () => {
    expect(rowToRank('甲')).toBeNull()
    expect(rowToRank('')).toBeNull()
    expect(rowToRank(null)).toBeNull()
  })
})

describe('unpackSeatText：一列打包了「区+排+座位」时拆开（后端兜底，不信 prompt）', () => {
  it('实测场景：「라区域2排1X」→ 区=라、排=2排、座位=1X', () => {
    expect(unpackSeatText('라区域2排1X', '1', '1X'))
      .toEqual({ section: '라', row_label: '2排', seat_no: '1X' })
  })

  it('中文表：「C2区3排12号」→ C2 / 3排 / 12号', () => {
    expect(unpackSeatText('C2区3排12号', null, null))
      .toEqual({ section: 'C2', row_label: '3排', seat_no: '12号' })
  })

  it('带空格照样拆', () => {
    expect(unpackSeatText('라 区域 1 排 X', null, null))
      .toEqual({ section: '라', row_label: '1排', seat_no: 'X' })
  })

  // ⚠️ 克制原则：这些都不该动
  it.each([
    ['A2', 'AH', '12'],          // 正常数据
    ['前排区', '3排', null],       // 区名含「排」但没有紧邻数字
    ['1F', 'C2区1排', null],      // 楼层场景，交给 repairFloorSection
    ['', null, null],
    [null, null, null],
  ])('不该拆的原样返回：section=%s', (sec, row, seat) => {
    expect(unpackSeatText(sec, row, seat)).toEqual({
      section: sec ?? null, row_label: row ?? null, seat_no: seat ?? null,
    })
  })

  it('拆不出区名（只剩说明词）就不动，宁可留给用户纠错', () => {
    expect(unpackSeatText('区域3排5号', null, null).section).toBe('区域3排5号')
  })

  it('打包串里没有座位号时，保留模型单独填的那个', () => {
    expect(unpackSeatText('B1区5排', null, '7号').seat_no).toBe('7号')
  })
})

describe('normalizeListing 接上兜底后', () => {
  it('打包列的行：区/排/座位都归位，排名次也跟着对', () => {
    const out = normalizeListing({ section: '라区域2排1X', row_label: '1', seat_no: '1X', price: 2450 })
    expect(out.section).toBe('라')
    expect(out.row_label).toBe('2排')
    expect(out.seat_no).toBe('1X')
    expect(out.row_rank).toBe(2)      // ← 之前是 1（座位号首位），排序会错
  })
})

describe('掩码座位 + 单独的「X范围」列 → 合成完整座位号', () => {
  it('打包串给掩码、模型给范围 → 1X(7-9)', () => {
    expect(unpackSeatText('라区域2排1X', null, '(7-9)').seat_no).toBe('1X(7-9)')
    expect(unpackSeatText('라 区域 1 排 X', null, '4-6').seat_no).toBe('X(4-6)')
  })
  it('范围列没给 → 就用掩码本身', () => {
    expect(unpackSeatText('라区域2排1X', null, null).seat_no).toBe('1X')
  })
  it('seat_no 不是范围（是真座位号）→ 以打包串里的为准，不乱拼', () => {
    expect(unpackSeatText('C2区3排12号', null, '12号').seat_no).toBe('12号')
  })
})
