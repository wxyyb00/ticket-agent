/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'

// recharts 的 ResponsiveContainer 依赖 ResizeObserver，jsdom 没有 → 桩掉。
// 图表 SVG 在 jsdom 里(容器 0 尺寸)本就画不出，测试断言走标题/图例这些纯 DOM。
globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }

// mock api：TrackPage 一挂载就 watchTrack(event.id)，这里喂真实场景回归的那份数据。
const watchTrack = vi.fn()
vi.mock('../api.js', () => ({
  watchTrack: (...a) => watchTrack(...a),
  removeWatch: vi.fn(),
}))
// SourceThumb 会拉图，测里不关心，桩掉。
vi.mock('../components/SourceThumb.jsx', () => ({ default: () => <div /> }))
vi.mock('../components/SourceViewer.jsx', () => ({ default: () => <div /> }))

import TrackPage from '../components/TrackPage.jsx'

const PINK = 'PPW 曼谷(粉色表)'
const BLUE = 'PPW取票后回国或者闪送(蓝色表)'

// 后端 buildPositionTrack 的输出形状（8.22|B2|BG 的真实回归）
const POSITION = {
  position_key: '8.22|B2|BG',
  meta: { section: 'B2', row_label: 'BG', show_date: '8.22', note: '连坐' },
  dates: ['2026-07-13', '2026-07-18', '2026-07-20'],
  tables: [
    { seller: PINK, last_seen: '2026-07-18', last_price: 12500, last_status: 'available', days_stale: 3,
      points: [
        { date: '2026-07-13', price: null, carried: false },
        { date: '2026-07-18', price: 12500, carried: false },
        { date: '2026-07-20', price: 12500, carried: true },
      ] },
    { seller: BLUE, last_seen: '2026-07-20', last_price: 14000, last_status: 'available', days_stale: 1,
      points: [
        { date: '2026-07-13', price: 24000, carried: false },
        { date: '2026-07-18', price: 14000, carried: false },
        { date: '2026-07-20', price: 14000, carried: false },
      ] },
  ],
  envelope: [
    { date: '2026-07-13', price: 24000, seller: BLUE, carried: false },
    { date: '2026-07-18', price: 12500, seller: PINK, carried: false },
    { date: '2026-07-20', price: 12500, seller: PINK, carried: true },
  ],
  current: { price: 12500, seller: PINK, as_of: '2026-07-18', days_stale: 3 },
  drop: { from: 24000, to: 12500, delta: -11500 },
  sources: [],
}

const renderPage = (positions) => {
  watchTrack.mockResolvedValue({ positions })
  render(<TrackPage event={{ id: 13, artist: 'PPW' }} />)
}

afterEach(() => { cleanup(); watchTrack.mockReset() })

describe('TrackPage 追踪页', () => {
  it('标题显示的「当前可买最低」是包络末值 12500，不是当天在更新的蓝色表 14000', async () => {
    renderPage([POSITION])
    expect(await screen.findByText('当前可买最低 ¥12500')).toBeTruthy()
    expect(screen.queryByText('当前可买最低 ¥14000')).toBeNull()
  })

  it('标题标注该报价已是 3 天前，来自粉色表', async () => {
    renderPage([POSITION])
    const stale = await screen.findByText((t) => t.includes('3天前') && t.includes(PINK))
    expect(stale).toBeTruthy()
  })

  it('跳水徽章按包络首→末算 ¥11500', async () => {
    renderPage([POSITION])
    expect(await screen.findByText(/↓跳水\s*11500/)).toBeTruthy()
  })

  it('图例每张表一行，并把最低那张（粉色表）标「最低」', async () => {
    renderPage([POSITION])
    await screen.findByText('当前可买最低 ¥12500')
    const legend = document.querySelector('.track-legend')
    const rows = legend.querySelectorAll('.track-legend-row')
    // 1 行包络 + 2 张表
    expect(rows.length).toBe(3)
    const pinkRow = [...rows].find((r) => r.textContent.includes(PINK))
    expect(within(pinkRow).getByText('最低')).toBeTruthy()
    expect(pinkRow.textContent).toContain('¥12500')
    expect(pinkRow.textContent).toContain('3天前')
  })

  it('没关注任何位置时给空态', async () => {
    renderPage([])
    expect(await screen.findByText(/还没关注任何位置/)).toBeTruthy()
  })
})
describe('TrackPage 随机票面档', () => {
  it('标题显示票面档随机及票面价，不留空区名', async () => {
    renderPage([{ ...POSITION, position_key: '8.8|FACE:1680|', meta: {
      section: null, section_scope: 'face_tier_random', face_price: 1680, show_date: '8.8',
    } }])
    expect(await screen.findByText(/票面档随机（1680档）/)).toBeTruthy()
  })
})