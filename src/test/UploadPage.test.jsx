/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import UploadPage, { hintIsShowDate } from '../components/UploadPage.jsx'

const ABORTED = 'ABORTED'
vi.mock('../api.js', () => ({
  ABORTED: 'ABORTED',
  parseImage: vi.fn(),
  parseText: vi.fn(),
  confirmListings: vi.fn(() => Promise.resolve({ inserted: 3 })),
  listUploads: vi.fn(() => Promise.resolve([])),
  patchUpload: vi.fn(() => Promise.resolve({})),
  // UploadEditor 的依赖（点缩略图会挂它），只需能安静挂载
  getUploadListings: vi.fn(() => Promise.resolve([])),
  getSellers: vi.fn(() => Promise.resolve([])),
  patchListing: vi.fn(() => Promise.resolve({})),
  deleteListing: vi.fn(() => Promise.resolve({})),
  deleteUpload: vi.fn(() => Promise.resolve({})),
}))
import { parseImage, confirmListings, listUploads, patchUpload, deleteUpload } from '../api.js'

const EV = { id: 1, artist: 'PPW', city: '曼谷', venue: '' }
const file = (name) => new File(['x'], name, { type: 'image/jpeg' })

// 一次解析结果（无警告，可直接入库）
const okParsed = (id) => ({ upload_id: id, rows: [{ section: 'A2', row_label: 'AH', price: 1 }], warnings: [], suggested_seller: 'PPW' })

// 让 parseImage 挂起，直到测试主动 resolve / reject —— 用来模拟"正在解析"
function pending() {
  let settle
  const p = new Promise((res, rej) => { settle = { res, rej } })
  return { p, ...settle }
}
const abortErr = () => Object.assign(new Error('已取消'), { code: ABORTED })

async function renderPage() {
  let u
  await act(async () => { u = render(<UploadPage event={EV} hasKey />) })
  return u
}
const pickFiles = (...names) => {
  const input = document.querySelector('input[type="file"]')
  fireEvent.change(input, { target: { files: names.map(file) } })
}

beforeEach(() => { vi.clearAllMocks(); listUploads.mockResolvedValue([]) })
afterEach(cleanup)

describe('UploadPage 解析中的取消按钮', () => {
  it('平时不显示取消；开始解析后才出现，并显示 n/n 进度', async () => {
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    await renderPage()
    expect(screen.queryByText('✕ 取消解析')).toBeNull()

    await act(async () => { pickFiles('1.jpg', '2.jpg') })
    expect(screen.getByText('✕ 取消解析')).toBeTruthy()
    expect(document.querySelector('.dropzone').textContent).toContain('解析中 0/2')

    await act(async () => { a.res(okParsed(1)) })
  })

  it('点取消 → 中断当前请求（AbortController 被 abort）', async () => {
    let captured
    parseImage.mockImplementationOnce((f, id, ctx, signal) => { captured = signal; return pending().p })
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })

    expect(captured.aborted).toBe(false)
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    expect(captured.aborted).toBe(true)   // ← 真的中断了，不是只改了个 UI 状态
  })

  it('取消后停止解析剩余的图（不会偷偷把后面几张传完）', async () => {
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg', '2.jpg', '3.jpg') })

    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    await act(async () => { a.rej(abortErr()) })

    expect(parseImage).toHaveBeenCalledTimes(1)   // 只发了第 1 张，后两张没动
  })

  it('取消不算「失败」，提示里说明已取消 + 剩余多少张未处理', async () => {
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg', '2.jpg', '3.jpg') })
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    await act(async () => { a.rej(abortErr()) })

    const note = document.querySelector('.notice').textContent
    expect(note).toContain('已取消')
    expect(note).toContain('剩余 3 张未处理')
    expect(note).not.toContain('失败')     // 取消不该被算成失败
  })

  it('**已入库的不会丢**：第 1 张成功后取消，第 1 张仍然入库', async () => {
    const a = pending()
    parseImage.mockResolvedValueOnce(okParsed(1)).mockReturnValueOnce(a.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg', '2.jpg', '3.jpg') })

    await waitFor(() => expect(confirmListings).toHaveBeenCalledTimes(1))   // 第 1 张已入库
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    await act(async () => { a.rej(abortErr()) })

    const note = document.querySelector('.notice').textContent
    expect(note).toContain('解析入库 1 张表')
    expect(note).toContain('共 3 条')
    expect(note).toContain('剩余 2 张未处理')
  })

  it('取消后回到可再次上传的状态（不卡在解析中）', async () => {
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    await act(async () => { a.rej(abortErr()) })

    expect(screen.queryByText('✕ 取消解析')).toBeNull()
    expect(document.querySelector('.dropzone').textContent).toContain('把截图拖到这里')
  })

  it('真失败（非取消）仍照常计入失败并保留原因', async () => {
    parseImage.mockRejectedValueOnce(new Error('模型未返回可解析的 JSON'))
    await renderPage()
    await act(async () => { pickFiles('bad.jpg') })
    await waitFor(() => expect(document.querySelector('.notice')).toBeTruthy())
    const note = document.querySelector('.notice').textContent
    expect(note).toContain('1 张失败')
    expect(note).toContain('模型未返回可解析的 JSON')
    expect(note).not.toContain('已取消')
  })

  it('解析中切换演唱会（卸载本组件）→ 那张继续解析并入库，不被 abort 丢掉', async () => {
    // App 按 event.id key，切场=卸载旧实例（新场因此不残留「解析中」）。但**不能**因卸载就
    // abort 在飞的请求，否则用户传的图既不出结果也不报错。回归点：卸载后解析仍完成、仍入库。
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    const u = await renderPage()
    await act(async () => { pickFiles('1.jpg') })
    await act(async () => { u.unmount() })            // 切到别的演唱会
    await act(async () => { a.res(okParsed(1)) })      // 后台解析完成
    expect(confirmListings).toHaveBeenCalledTimes(1)   // ← 仍入库到原来那场，没丢
  })

  it('点取消不会误触发 dropzone 的选文件（事件不冒泡）', async () => {
    const a = pending()
    parseImage.mockReturnValueOnce(a.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })

    const input = document.querySelector('input[type="file"]')
    const clickSpy = vi.spyOn(input, 'click')
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    expect(clickSpy).not.toHaveBeenCalled()

    await act(async () => { a.rej(abortErr()) })
  })
})

describe('hintIsShowDate 演出日误判守卫（纯函数）', () => {
  it('hint 命中 event.show_dates → true（该守用户选择）', () => {
    expect(hintIsShowDate('8.21', '8.21,8.22', [])).toBe(true)
    expect(hintIsShowDate('2026.8.22', '8.21,8.22')).toBe(true)
  })
  it('hint 命中解析行的 show_date → true', () => {
    expect(hintIsShowDate('8.21', '', [{ show_date: '8.21' }])).toBe(true)
  })
  it('hint 是普通报价日（非演出日）→ false（照常采用）', () => {
    expect(hintIsShowDate('8.15', '8.21,8.22', [{ show_date: '8.21' }])).toBe(false)
  })
  it('空 hint / 空日期 → false', () => {
    expect(hintIsShowDate(null, '8.21')).toBe(false)
    expect(hintIsShowDate('8.21', '')).toBe(false)
  })
})

describe('报价日期回填：演出日误判守卫（集成）', () => {
  const EV_D = { id: 1, artist: 'PPW', show_dates: '8.21,8.22' }
  it('hint 命中演出日 → 守用户选的上传日期，不采用', async () => {
    parseImage.mockResolvedValueOnce({ upload_id: 1, rows: [{ section: 'A2', show_date: '8.21', price: 1 }], warnings: [], suggested_seller: 'PPW', quote_date_hint: '8.21' })
    await act(async () => { render(<UploadPage event={EV_D} hasKey />) })
    await act(async () => { pickFiles('1.jpg') })
    await waitFor(() => expect(confirmListings).toHaveBeenCalled())
    expect(confirmListings.mock.calls[0][0].quote_date).toBe(new Date().toISOString().slice(0, 10))
  })
  it('hint 是普通日期（非演出日）→ 采用为报价日期', async () => {
    parseImage.mockResolvedValueOnce({ upload_id: 1, rows: [{ section: 'A2', show_date: '8.21', price: 1 }], warnings: [], suggested_seller: 'PPW', quote_date_hint: '8.15' })
    await act(async () => { render(<UploadPage event={EV_D} hasKey />) })
    await act(async () => { pickFiles('1.jpg') })
    await waitFor(() => expect(confirmListings).toHaveBeenCalled())
    expect(confirmListings.mock.calls[0][0].quote_date).toBe(`${new Date().getFullYear()}-08-15`)
  })
})

describe('UploadPage 拖拽归类', () => {
  const UPS = [
    { id: 10, seller_label: '粉表', quote_date: '2026-07-18', file_url: '/f/10.jpg', listing_count: 3 },
    { id: 11, seller_label: '蓝表', quote_date: '2026-07-19', file_url: '/f/11.jpg', listing_count: 2 },
  ]
  const grp = (s) => document.querySelector(`[data-seller="${s}"]`)
  // jsdom 里 getBoundingClientRect 恒为 0，给两组喂互不重叠的横向坐标
  function layout() {
    grp('粉表').getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 100, x: 0, y: 0, width: 200, height: 100 })
    grp('蓝表').getBoundingClientRect = () => ({ left: 200, right: 400, top: 0, bottom: 100, x: 200, y: 0, width: 200, height: 100 })
  }

  it('把缩略图从「粉表」拖到「蓝表」→ patchUpload 改 seller_label', async () => {
    listUploads.mockResolvedValue(UPS)
    await renderPage()
    await waitFor(() => expect(grp('粉表')).toBeTruthy())
    const thumb = grp('粉表').querySelector('.thumb-cell')
    layout()
    await act(async () => {
      fireEvent.pointerDown(thumb, { clientX: 50, clientY: 50 })
      fireEvent.pointerMove(thumb, { clientX: 300, clientY: 50 })   // 移到「蓝表」组上方
      fireEvent.pointerUp(thumb)
    })
    await waitFor(() => expect(patchUpload).toHaveBeenCalledWith(10, { seller_label: '蓝表', quote_date: '2026-07-18' }))
  })

  it('回归：只点不拖（tap）→ 打开纠错抽屉，不调 patchUpload', async () => {
    listUploads.mockResolvedValue(UPS)
    await renderPage()
    await waitFor(() => expect(grp('粉表')).toBeTruthy())
    const thumb = grp('粉表').querySelector('.thumb-cell')
    await act(async () => {
      fireEvent.pointerDown(thumb, { clientX: 50, clientY: 50 })
      fireEvent.pointerUp(thumb)   // 无位移
      fireEvent.click(thumb)
    })
    expect(patchUpload).not.toHaveBeenCalled()
    expect(screen.getByText('🔧 纠错 / 编辑')).toBeTruthy()
  })
})

describe('UploadPage 票面档随机反馈', () => {
  it('N/A 归一后入库，明确提示会按票面价匹配候选区', async () => {
    parseImage.mockResolvedValueOnce({
      upload_id: 99,
      rows: [{ section: null, section_scope: 'face_tier_random', face_price: 1680, price: 1600 }],
      warnings: [],
    })
    await renderPage()
    await act(async () => { pickFiles('na.jpg') })
    await waitFor(() => expect(screen.getByText(/识别到 1 条“票面档随机”报价/)).toBeTruthy())
  })
})

describe('UploadPage 概览信息冲突', () => {
  it('城市/场馆/日期明确冲突时暂停自动入库，等待人工决定', async () => {
    parseImage.mockResolvedValueOnce({
      upload_id: 100,
      rows: [{ section: 'A2', row_label: 'A', price: 1000 }],
      warnings: [{ code: 'city_mismatch', message: '图上城市是澳门，当前场次是曼谷。' }],
    })
    await renderPage()
    await act(async () => { pickFiles('wrong-city.jpg') })
    expect(confirmListings).not.toHaveBeenCalled()
    expect((await screen.findAllByText(/已暂缓入库/)).length).toBeGreaterThan(0)
    expect(screen.getByText(/图上城市是澳门/)).toBeTruthy()
    expect(screen.getByText('确认无误，仍然入库')).toBeTruthy()
  })

  it('丢弃可疑解析时删除已落盘的图片上传记录', async () => {
    parseImage.mockResolvedValueOnce({
      upload_id: 101,
      rows: [{ section: 'A2', price: 1000 }],
      warnings: [{ code: 'city_mismatch', message: '图上城市是澳门，当前场次是曼谷。' }],
    })
    await renderPage()
    await act(async () => { pickFiles('wrong-city.jpg') })
    await act(async () => { fireEvent.click(screen.getByText('丢弃（删除图片）')) })
    expect(deleteUpload).toHaveBeenCalledWith(101)
    expect(screen.getByText(/已丢弃/)).toBeTruthy()
  })
})
