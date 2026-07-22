/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import UploadPage from '../components/UploadPage.jsx'

const ABORTED = 'ABORTED'
vi.mock('../api.js', () => ({
  ABORTED: 'ABORTED',
  parseImage: vi.fn(),
  parseText: vi.fn(),
  confirmListings: vi.fn(() => Promise.resolve({ inserted: 3 })),
  listUploads: vi.fn(() => Promise.resolve([])),
}))
import { parseImage, confirmListings, listUploads } from '../api.js'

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
