/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../api.js', () => ({
  getConfig: vi.fn(() => Promise.resolve({ hasKey: true, authRequired: false })),
  listEvents: vi.fn(() => Promise.resolve([
    { id: 1, artist: '待删除场', city: '澳门', show_dates: '8.8' },
    { id: 2, artist: '保留场', city: '曼谷', show_dates: '8.9' },
  ])),
}))

vi.mock('../components/Gate.jsx', () => ({ default: () => <div>口令页</div> }))
vi.mock('../components/EventModal.jsx', () => ({ default: () => <div>新建弹窗</div> }))
vi.mock('../components/UploadPage.jsx', () => ({ default: ({ event }) => <div>上传页：{event.artist}</div> }))
// 用挂载计数暴露「切场时有没有重新挂载」——许愿池残留就是因为没重新挂载
let rankMounts = 0
vi.mock('../components/RankPage.jsx', () => ({
  default: ({ event }) => {
    const React = require('react')
    React.useEffect(() => { rankMounts += 1 }, [])
    return <div>找位置页：{event.artist}</div>
  },
}))
vi.mock('../components/TrackPage.jsx', () => ({ default: () => <div>追踪页</div> }))
vi.mock('../components/TrendsPage.jsx', () => ({ default: () => <div>趋势页</div> }))
vi.mock('../components/InfoPage.jsx', () => ({
  default: ({ event, onDeleted }) => (
    <button onClick={() => onDeleted(event.id, {
      artist: event.artist,
      deleted: { listings: 4, uploads: 1, tiers: 2 },
      events: [{ id: 2, artist: '保留场', city: '曼谷', show_dates: '8.9' }],
    })}>
      模拟删除当前场
    </button>
  ),
}))

import App from '../App.jsx'

describe('App 删除演唱会后的反馈与导航', () => {
  beforeEach(() => {
    window.scrollTo = vi.fn()
  })

  it('即使还有其他场次，也回到未选场首页并在顶部明确提示已删除', async () => {
    render(<App />)
    await screen.findByText('上传页：待删除场')

    fireEvent.click(screen.getByRole('button', { name: '概览' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '模拟删除当前场' }))
    })

    expect(screen.getByText(/已删除「待删除场」：4 条报价、1 张上传、2 条原价基准/)).toBeTruthy()
    expect(screen.getByText('三步开始比价')).toBeTruthy()
    expect(screen.queryByText('上传页：保留场')).toBeNull()

    const picker = screen.getByRole('combobox')
    expect(picker.value).toBe('')
    expect(screen.getByRole('option', { name: '请选择演唱会' })).toBeTruthy()
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0)

    fireEvent.change(picker, { target: { value: '2' } })
    await waitFor(() => expect(screen.getByText('上传页：保留场')).toBeTruthy())
  })
})

// ── 回归：切换演唱会时【找位置】必须重新挂载 ──
// 不给 key 的话 React 复用同一实例 → 上一场选的区还留在许愿池里，
// 榜单/预算也是旧的，用户只能手动刷新（实测踩过）。
describe('切换演唱会时页面状态不串场', () => {
  it('【找位置】随场次重新挂载（key=event.id），不残留上一场的许愿池', async () => {
    render(<App />)
    await screen.findByText('上传页：待删除场')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /找位置/ })) })
    await screen.findByText('找位置页：待删除场')
    const before = rankMounts

    // 切到另一场（顶部下拉）
    await act(async () => { fireEvent.change(document.querySelector('select.picker'), { target: { value: '2' } }) })
    await screen.findByText('找位置页：保留场')
    expect(rankMounts).toBeGreaterThan(before)   // ← 真的重新挂载了，state 归零
  })
})
