/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import UploadPage, { hintIsShowDate } from '../components/UploadPage.jsx'

const ABORTED = 'ABORTED'
vi.mock('../api.js', () => ({
  ABORTED: 'ABORTED',
  parseImageJob: vi.fn(),
  parseTextJob: vi.fn(),
  cancelParseJob: vi.fn(() => Promise.resolve({})),
  claimParseJob: vi.fn(() => Promise.resolve({ ok: true })),
  listParseJobs: vi.fn(() => Promise.resolve([])),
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
import { parseImageJob as parseImage, parseTextJob, cancelParseJob, claimParseJob, listParseJobs, confirmListings, listUploads, patchUpload, deleteUpload } from '../api.js'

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
    expect(document.querySelector('.dropzone').textContent).toContain('正在解析第 1/2 张')
    // 有进度条，且不会一上来就走满（真实耗时波动大，走满还没结果会让人以为卡死）
    const bar = document.querySelector('.parse-bar')
    expect(bar).toBeTruthy()
    expect(Number(bar.getAttribute('aria-valuenow'))).toBeLessThan(100)

    await act(async () => { a.res(okParsed(1)) })
  })

  it('点取消 → 通知后端取消该任务（结果作废、已落盘的图会被清掉）', async () => {
    let captured
    parseImage.mockImplementationOnce((f, id, ctx, hooks) => { hooks?.onJob?.('job-x'); captured = hooks; return pending().p })
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })

    expect(cancelParseJob).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByText('✕ 取消解析')) })
    expect(cancelParseJob).toHaveBeenCalledWith('job-x')   // ← 真的通知了后端，不是只改 UI 状态
    expect(captured.shouldStop()).toBe(true)               // ← 循环也会停下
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

// ── 回归：切场/刷新导致「图片入库但显示未命名来源」──
// 根因：报价入库要等前端拿到解析结果再调 confirmListings，而图片在提交那刻就落盘了。
// 前端一断（切演唱会=本组件被 key 卸载 / 刷新 / 关标签），任务照跑完却没人取结果。
describe('中断的解析结果可以捡回', () => {
  it('挂载时把「已完成但没人入库」的任务补入库，并告诉用户', async () => {
    listParseJobs.mockResolvedValueOnce([
      { id: 'j-lost', kind: 'table', status: 'done', result: okParsed(1) },
    ])
    await renderPage()
    await waitFor(() => expect(confirmListings).toHaveBeenCalled())
    expect(claimParseJob).toHaveBeenCalledWith('j-lost')
    expect(screen.getByText(/已自动补入之前中断的解析结果/)).toBeTruthy()
  })

  it('领取失败（别人已入库）→ 绝不重复写入 listings', async () => {
    listParseJobs.mockResolvedValueOnce([
      { id: 'j-dup', kind: 'table', status: 'done', result: okParsed(1) },
    ])
    claimParseJob.mockResolvedValueOnce({ ok: false })
    await renderPage()
    await waitFor(() => expect(claimParseJob).toHaveBeenCalledWith('j-dup'))
    expect(confirmListings).not.toHaveBeenCalled()
  })

  // ⚠️ 用户实测踩到的：后端没重启、claim 路由 404 → 每张表都被判成「已入库」→ 全变成 0 报价的孤儿。
  // 领取**请求失败**必须放行：重复入库看得见可删，误跳过是静默丢掉整张表。
  it('claim 请求本身失败（网络/404）→ 仍然入库，不静默丢数据', async () => {
    claimParseJob.mockRejectedValueOnce(new Error('请求失败 (404)'))
    // 必须真的产生 job id，否则 claimOk 会因为「没有任务号」直接放行，测不到这条路径
    parseImage.mockImplementationOnce((f, id, ctx, hooks) => { hooks?.onJob?.('j404'); return Promise.resolve(okParsed(1)) })
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })
    await waitFor(() => expect(confirmListings).toHaveBeenCalledTimes(1))
  })

  it('还在 pending 的任务不当作可入库（结果都还没有）', async () => {
    listParseJobs.mockResolvedValueOnce([{ id: 'j-run', kind: 'table', status: 'pending' }])
    await renderPage()
    await waitFor(() => expect(listParseJobs).toHaveBeenCalled())
    expect(confirmListings).not.toHaveBeenCalled()
  })

  it('0 报价且无卖家名的孤儿上传单独标出来，不伪装成正常来源', async () => {
    listUploads.mockResolvedValue([
      { id: 9, file_url: '/x.jpg', seller_label: null, listing_count: 0, created_at: '2026-08-01' },
    ])
    await renderPage()
    await waitFor(() => expect(screen.getByText(/解析未完成（无报价）/)).toBeTruthy())
    expect(screen.queryByText('未命名来源')).toBeNull()
  })
})

// ── 解析进行中还能继续加图（解析在后台跑，没理由不让加）──
describe('解析队列可追加', () => {
  it('解析中再选图 → 排进队列接着解析，不被丢弃也不另起一个 worker', async () => {
    const a = pending(), b = pending()
    parseImage.mockReturnValueOnce(a.p).mockReturnValueOnce(b.p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })
    expect(document.querySelector('.dropzone').textContent).toContain('正在解析第 1/1 张')

    // 第 1 张还没好，又拖进来 2 张
    await act(async () => { pickFiles('2.jpg', '3.jpg') })
    expect(document.querySelector('.dropzone').textContent).toContain('/3 张')
    expect(parseImage).toHaveBeenCalledTimes(1)      // 仍是顺序处理，没并发去挤上游

    await act(async () => { a.res(okParsed(1)) })
    await waitFor(() => expect(parseImage).toHaveBeenCalledTimes(2))   // 自动接着做第 2 张
  })

  it('解析中提示用户可以继续加图', async () => {
    parseImage.mockReturnValueOnce(pending().p)
    await renderPage()
    await act(async () => { pickFiles('1.jpg') })
    expect(screen.getByText(/可以继续拖图进来/)).toBeTruthy()
  })
})

// ── 粘贴文本也要能拦「传错演唱会」（和图片同一套 BLOCKING）──
describe('文本解析的传错场次拦截', () => {
  it('文本里的团名/城市/场馆对不上 → 暂缓入库，摆出警告让用户定夺', async () => {
    parseTextJob.mockResolvedValueOnce({
      upload_id: 5, rows: [{ section: 'A2', row_label: 'AH', price: 1 }],
      warnings: [
        { code: 'artist_mismatch', message: '写的是「PLAVE」，当前场次是「PPW」' },
        { code: 'city_mismatch', message: '写的城市是「首尔」，当前场次城市是「曼谷」' },
      ],
    })
    await renderPage()
    await act(async () => { fireEvent.click(screen.getByText('📝 粘贴文本')) })
    await act(async () => {
      fireEvent.change(document.querySelector('textarea'), { target: { value: 'PLAVE 首尔 8.21 A2 AH 1X 18000' } })
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /解析并入库/ })) })

    // 警告块摆出来了（文本框里也有 PLAVE，所以按警告区域断言）
    const warn = document.querySelector('.notice.warn')
    expect(warn).toBeTruthy()
    expect(warn.textContent).toContain('PLAVE')
    expect(warn.textContent).toContain('粘贴的文本')
    expect(confirmListings).not.toHaveBeenCalled()   // ← 没有悄悄入库
  })

  it('没有冲突 → 照常入库', async () => {
    parseTextJob.mockResolvedValueOnce({
      upload_id: 6, rows: [{ section: 'A2', row_label: 'AH', price: 1 }], warnings: [],
    })
    await renderPage()
    await act(async () => { fireEvent.click(screen.getByText('📝 粘贴文本')) })
    await act(async () => {
      fireEvent.change(document.querySelector('textarea'), { target: { value: '8.21 A2 AH 1X 18000' } })
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /解析并入库/ })) })
    expect(confirmListings).toHaveBeenCalled()
  })
})

// ── 回归：切到别的演唱会再回来，进行中的解析要能接上 ──
// 之前只处理 done 的任务，pending 的既不接进度条、又因为 0 报价被标成「解析未完成」，
// 用户会以为解析被中断了。
describe('回到本场时接手仍在跑的解析', () => {
  const runningJob = { id: 'j-run', kind: 'table', status: 'pending', meta: { upload_id: 9 } }

  it('把进行中的图标成「正在解析中」，不是「解析未完成」', async () => {
    listParseJobs.mockResolvedValueOnce([runningJob])
    listUploads.mockResolvedValue([{ id: 9, file_url: '/x.jpg', seller_label: null, listing_count: 0 }])
    await renderPage()
    await waitFor(() => expect(screen.getByText(/正在解析中/)).toBeTruthy())
    expect(screen.queryByText(/解析未完成/)).toBeNull()
  })

  it('接上进度条（用户看得见它还在跑）', async () => {
    listParseJobs.mockResolvedValueOnce([runningJob])
    await renderPage()
    await waitFor(() => expect(document.querySelector('.parse-bar')).toBeTruthy())
  })

  it('⚠️ 绝不删除仍被任务引用的 upload（哪怕它此刻 0 报价）', async () => {
    listParseJobs.mockResolvedValueOnce([runningJob])
    listUploads.mockResolvedValue([{ id: 9, file_url: '/x.jpg', seller_label: null, listing_count: 0 }])
    await renderPage()
    await waitFor(() => expect(listParseJobs).toHaveBeenCalled())
    expect(deleteUpload).not.toHaveBeenCalled()
  })

  it('done 但还没入库的任务，其 upload 同样不能删（可能正被别的实例入库）', async () => {
    listParseJobs.mockResolvedValueOnce([
      { id: 'j-done', kind: 'table', status: 'done', meta: { upload_id: 9 }, result: okParsed(9) },
    ])
    listUploads.mockResolvedValue([{ id: 9, file_url: '/x.jpg', seller_label: null, listing_count: 0 }])
    await renderPage()
    await waitFor(() => expect(confirmListings).toHaveBeenCalled())
    expect(deleteUpload).not.toHaveBeenCalled()
  })
})
