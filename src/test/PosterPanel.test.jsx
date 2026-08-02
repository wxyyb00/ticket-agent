/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import PosterPanel from '../components/PosterPanel.jsx'
import { moveSection, copySection } from '../components/TierEditor.jsx'

vi.mock('../api.js', () => ({
  parsePoster: vi.fn(),
  cancelParseJob: vi.fn(() => Promise.resolve({})),
  claimParseJob: vi.fn(() => Promise.resolve({ ok: true })),
  listParseJobs: vi.fn(() => Promise.resolve([])),
  getParseJob: vi.fn(),
  confirmTiers: vi.fn(() => Promise.resolve({})),
  deleteUpload: vi.fn(() => Promise.resolve({})),
}))
import { parsePoster, getParseJob } from '../api.js'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const EV = { id: 1, artist: 'PPW', city: '曼谷', venue: '' }

describe('moveSection 纯函数（拖拽改档）', () => {
  const bk = () => ([{ price: 200, sections: ['B1'] }, { price: 100, sections: ['A1', 'A2'] }])

  it('把区从一档移到另一档', () => {
    const out = moveSection(bk(), 1, 'A1', 0)
    expect(out[0].sections).toEqual(['B1', 'A1'])
    expect(out[1].sections).toEqual(['A2'])
  })

  it('目标档已有同名区 → 不重复添加（一区多价合法）', () => {
    const out = moveSection([{ sections: ['A1'] }, { sections: ['A1'] }], 0, 'A1', 1)
    expect(out[0].sections).toEqual([])
    expect(out[1].sections).toEqual(['A1'])
  })

  it('拖到自己 / 非法下标 → 原样返回', () => {
    const b = bk()
    expect(moveSection(b, 0, 'B1', 0)).toBe(b)
    expect(moveSection(b, 0, 'B1', 9)).toBe(b)
  })
})

describe('copySection 纯函数（Alt 拖=复制）', () => {
  it('复制到目标档，源档保留', () => {
    const out = copySection([{ sections: ['B1'] }, { sections: ['A1', 'A2'] }], 'A1', 0)
    expect(out[0].sections).toEqual(['B1', 'A1'])
    expect(out[1].sections).toEqual(['A1', 'A2'])   // 源档不变
  })
  it('目标档已有同名区 / 非法下标 → 原样返回', () => {
    const b = [{ sections: ['A1'] }, { sections: ['A1'] }]
    expect(copySection(b, 'A1', 0)).toBe(b)
    expect(copySection(b, 'A1', 9)).toBe(b)
  })
})

// ── 驱动到「第三步：分桶确认」，好测拖拽交互 ──
async function toBuckets() {
  // 海报解析是后台任务：提交只拿到 job_id，结果靠轮询 getParseJob 取回。
  parsePoster.mockResolvedValueOnce({ job_id: 'job-1', poster_upload_id: 7, poster_uploads: [] })
  getParseJob.mockResolvedValue({
    id: 'job-1', status: 'done',
    result: {
      poster_upload_id: 7, poster_uploads: [], warnings: [],
      tiers: [
        { section: 'A1', face_price: 100, tier_name: '内场' },
        { section: 'A2', face_price: 100, tier_name: '内场' },
        { section: 'B1', face_price: 200, tier_name: '看台' },
      ], legend: [], event_info: null, filled: {},
    },
  })
  render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
  const fileInput = document.querySelector('input[type="file"]')
  await act(async () => { fireEvent.change(fileInput, { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } }) })
  // 结果要等一轮轮询（首轮 500ms），比默认 1s 的 waitFor 宽一点
  await waitFor(() => expect(document.querySelectorAll('.bucket').length).toBe(2), { timeout: 3000 })
}

const buckets = () => [...document.querySelectorAll('.bucket')]
const pills = () => [...document.querySelectorAll('.pill')]
const bucketSections = (bi) => [...buckets()[bi].querySelectorAll('.pill')].map((p) => p.textContent.replace('✕', '').trim())
const pill = (name) => pills().find((p) => p.textContent.replace('✕', '').trim() === name)
// jsdom 里 getBoundingClientRect 恒为 0，给每档喂互不重叠的横向坐标
function layoutBuckets() {
  buckets().forEach((el, i) => {
    el.getBoundingClientRect = () => ({ left: i * 300, right: i * 300 + 300, top: 0, bottom: 120, x: i * 300, y: 0, width: 300, height: 120 })
  })
}

describe('PosterPanel 确认页拖拽改档', () => {
  it('分桶正确：看台(B1) 在前、内场(A1,A2) 在后', async () => {
    await toBuckets()
    expect(bucketSections(0)).toEqual(['B1'])
    expect(bucketSections(1)).toEqual(['A1', 'A2'])
  })

  it('把 A1 从内场档拖进看台档 → 两档 sections 都变了', async () => {
    await toBuckets()
    const container = document.querySelector('.poster-split .grow')
    const a1 = pill('A1')
    layoutBuckets()
    fireEvent.pointerDown(a1, { clientX: 350, clientY: 60 })   // 起点在第 2 档（内场）
    fireEvent.pointerMove(container, { clientX: 150, clientY: 60 })  // 移到第 1 档（看台）上方
    fireEvent.pointerUp(container)
    expect(bucketSections(0)).toContain('A1')
    expect(bucketSections(1)).toEqual(['A2'])
  })

  it('按住 Alt 拖 A1 → 复制到看台档，内场档仍保留 A1（一区多价）', async () => {
    await toBuckets()
    const container = document.querySelector('.poster-split .grow')
    const a1 = pill('A1')
    layoutBuckets()
    fireEvent.pointerDown(a1, { clientX: 350, clientY: 60 })
    fireEvent.pointerMove(container, { clientX: 150, clientY: 60 })
    fireEvent.pointerUp(container, { altKey: true })   // 按住 Alt 松手 = 复制
    expect(bucketSections(0)).toContain('A1')
    expect(bucketSections(1)).toEqual(['A1', 'A2'])   // 源档保留
  })

  it('回归：只按下不移动（tap）→ 仍是选中，不当拖拽', async () => {
    await toBuckets()
    const b1 = pill('B1')
    fireEvent.pointerDown(b1, { clientX: 50, clientY: 60 })
    fireEvent.pointerUp(b1)   // 无位移，冒泡到 .grow
    fireEvent.click(b1)
    expect(b1.classList.contains('sel')).toBe(true)
  })
})

// ── 海报改后台异步解析（用户不必干等）──
describe('海报后台解析', () => {
  async function submitPoster() {
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    const fileInput = document.querySelector('input[type="file"]')
    await act(async () => { fireEvent.change(fileInput, { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } }) })
  }

  it('提交后立刻提示「后台解析中」，并告诉用户可以先走开（内联在页面里，不会因关窗丢进度）', async () => {
    parsePoster.mockResolvedValueOnce({ job_id: 'j1', poster_upload_id: 7, poster_uploads: [] })
    getParseJob.mockResolvedValue({ id: 'j1', status: 'pending' })
    await submitPoster()
    await waitFor(() => expect(screen.getByText(/正在后台解析海报/)).toBeTruthy())
    expect(screen.getByText(/可以先去别的页面传报价表/)).toBeTruthy()
    // 还在解析时不该已经进确认页
    expect(document.querySelectorAll('.bucket').length).toBe(0)
  })

  it('轮询到 failed → 把错误显示给用户，不是无限转圈', async () => {
    parsePoster.mockResolvedValueOnce({ job_id: 'j2', poster_upload_id: 7, poster_uploads: [] })
    getParseJob.mockResolvedValue({ id: 'j2', status: 'failed', error: '海报解析失败：上游超时' })
    await submitPoster()
    await waitFor(() => expect(screen.getByText(/上游超时/)).toBeTruthy(), { timeout: 3000 })
    expect(screen.queryByText(/正在后台解析海报/)).toBeNull()
  })

  it('先 pending 再 done → 结果到了自动进确认页', async () => {
    parsePoster.mockResolvedValueOnce({ job_id: 'j3', poster_upload_id: 7, poster_uploads: [] })
    getParseJob
      .mockResolvedValueOnce({ id: 'j3', status: 'pending' })
      .mockResolvedValue({
        id: 'j3', status: 'done',
        result: { poster_upload_id: 7, poster_uploads: [], warnings: [], legend: [], event_info: null, filled: {},
          tiers: [{ section: 'A1', face_price: 100 }] },
      })
    await submitPoster()
    await waitFor(() => expect(document.querySelectorAll('.bucket').length).toBe(1), { timeout: 6000 })
  })
})


// ── 本次修复的核心：面板内联在页面里，不是弹窗 ──
describe('内联面板（修复：弹窗一关就丢进度、也没法删海报重传）', () => {
  it('解析中不渲染任何 overlay/modal —— 它就长在页面里，不会被关掉', async () => {
    parsePoster.mockResolvedValueOnce({ job_id: 'j1', poster_upload_id: 7, poster_uploads: [] })
    getParseJob.mockResolvedValue({ id: 'j1', status: 'pending' })
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    const fileInput = document.querySelector('input[type="file"]')
    await act(async () => { fireEvent.change(fileInput, { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } }) })
    await waitFor(() => expect(screen.getByText(/正在后台解析海报/)).toBeTruthy())
    expect(document.querySelector('.overlay')).toBeNull()
    expect(document.querySelector('.modal')).toBeNull()
  })

  it('解析中不给再传一批（避免两个任务打架，进度条也只认一个）', async () => {
    parsePoster.mockResolvedValueOnce({ job_id: 'j2', poster_upload_id: 7, poster_uploads: [] })
    getParseJob.mockResolvedValue({ id: 'j2', status: 'pending' })
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } })
    })
    await waitFor(() => expect(screen.getByText(/正在后台解析海报/)).toBeTruthy())
    expect(screen.queryByText(/上传海报解析原价/)).toBeNull()
  })

  it('确认保存后回调 onSaved（概览页据此刷新档位和海报列表）', async () => {
    const onSaved = vi.fn(() => Promise.resolve())
    parsePoster.mockResolvedValueOnce({ job_id: 'j3', poster_upload_id: 7, poster_uploads: [] })
    getParseJob.mockResolvedValue({
      id: 'j3', status: 'done',
      result: { poster_upload_id: 7, poster_uploads: [], warnings: [], legend: [], event_info: null, filled: {},
        tiers: [{ section: 'A1', face_price: 100 }] },
    })
    render(<PosterPanel event={EV} hasKey onSaved={onSaved} />)
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } })
    })
    await waitFor(() => expect(document.querySelectorAll('.bucket').length).toBe(1), { timeout: 3000 })
    await act(async () => { fireEvent.click(screen.getByText(/确认并保存/)) })
    expect(onSaved).toHaveBeenCalled()
  })
})

describe('海报取消解析', () => {
  it('解析中有取消按钮；点了就通知后端作废（结果丢弃 + 清掉已落盘的图）', async () => {
    const { cancelParseJob } = await import('../api.js')
    parsePoster.mockResolvedValueOnce({ job_id: 'jc', poster_upload_id: 9, poster_uploads: [{ id: 9, file_url: '/a.jpg' }] })
    getParseJob.mockResolvedValue({ id: 'jc', status: 'pending' })
    const onSaved = vi.fn(() => Promise.resolve())
    render(<PosterPanel event={EV} hasKey onSaved={onSaved} />)
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } })
    })
    await waitFor(() => expect(screen.getByText('✕ 取消解析')).toBeTruthy())

    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    expect(cancelParseJob).toHaveBeenCalledWith('jc')
    // 回到可再传的状态，不卡在解析中
    expect(screen.queryByText(/正在后台解析海报/)).toBeNull()
    expect(screen.getByRole('button', { name: /上传海报解析原价/ })).toBeTruthy()
  })
})

// ── 切页面回来要能接上（离开【概览】= 本组件卸载 → 轮询停、job_id 丢）──
describe('海报解析跨页面续接', () => {
  it('还在跑的任务：挂载即接上进度，并把缩略图摆回来（不用干等解析完）', async () => {
    const { listParseJobs } = await import('../api.js')
    listParseJobs.mockResolvedValueOnce([
      { id: 'jp', kind: 'poster', status: 'pending', meta: { poster_uploads: [{ id: 3, file_url: '/p.jpg' }] } },
    ])
    getParseJob.mockResolvedValue({ id: 'jp', status: 'pending' })
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    await waitFor(() => expect(screen.getByText(/正在后台解析海报/)).toBeTruthy())
    expect(document.querySelector('img[src="/p.jpg"]')).toBeTruthy()
  })

  it('已解析完但没被确认过的：回来直接摆出确认界面', async () => {
    const { listParseJobs } = await import('../api.js')
    listParseJobs.mockResolvedValueOnce([
      { id: 'jd', kind: 'poster', status: 'done',
        result: { poster_upload_id: 3, poster_uploads: [], warnings: [], legend: [], event_info: null, filled: {},
          tiers: [{ section: 'A1', face_price: 100 }] } },
    ])
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    await waitFor(() => expect(document.querySelectorAll('.bucket').length).toBe(1))
  })

  it('已被确认过的（claim 领不到）不再重复弹确认——否则每次回概览页都弹一次', async () => {
    const { listParseJobs, claimParseJob } = await import('../api.js')
    listParseJobs.mockResolvedValueOnce([
      { id: 'jc2', kind: 'poster', status: 'done', result: { tiers: [{ section: 'A1', face_price: 100 }], warnings: [], legend: [] } },
    ])
    claimParseJob.mockResolvedValueOnce({ ok: false })
    render(<PosterPanel event={EV} hasKey onSaved={() => Promise.resolve()} />)
    await waitFor(() => expect(claimParseJob).toHaveBeenCalledWith('jc2'))
    expect(document.querySelectorAll('.bucket').length).toBe(0)
  })
})
