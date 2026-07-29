/** @vitest-environment jsdom */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import InfoPage from '../components/InfoPage.jsx'

// InfoPage 会拉 tiers / posters / face-check，这里全部打桩，只测删除流程的交互
vi.mock('../api.js', () => ({
  getTiers: vi.fn(() => Promise.resolve([])),
  getEventPosters: vi.fn(() => Promise.resolve([])),
  getFaceCheck: vi.fn(() => Promise.resolve({ suggestions: [] })),
  applyFaceFix: vi.fn(() => Promise.resolve({ updated: 1, inserted: 0 })),
  reviewTiers: vi.fn(() => Promise.resolve({ confirmed: 1 })),
  patchTier: vi.fn(() => Promise.resolve({})),
  deleteTier: vi.fn(() => Promise.resolve({ ok: true })),
  addTier: vi.fn(() => Promise.resolve({ inserted: 1 })),
  deleteEvent: vi.fn(() => Promise.resolve({ artist: 'PPW', deleted: { listings: 1, uploads: 2, tiers: 3 }, events: [] })),
  updateEvent: vi.fn((id, body) => Promise.resolve({ id, ...body })),
}))
import { deleteEvent, getFaceCheck, applyFaceFix, getTiers, reviewTiers, patchTier, deleteTier, addTier, updateEvent } from '../api.js'

const EV = (over = {}) => ({
  id: 1, artist: 'PPW', tour_name: '', city: '曼谷', venue: '', show_dates: '',
  face_currency: 'THB', face_fx_to_cny: 0.21,
  listing_count: 136, upload_count: 10, tier_count: 42, watch_count: 7, ...over,
})

// 渲染并把首屏异步请求（打桩的 tiers/posters）刷完，避免 act 警告淹没真问题
async function renderInfo(props) {
  let u
  await act(async () => { u = render(<InfoPage {...props} />) })
  return u
}
async function switchEvent(u, props) {
  await act(async () => { u.rerender(<InfoPage {...props} />) })
}

const openConfirm = () => fireEvent.click(screen.getByText('🗑 删除这场演唱会'))
const typeName = (ph, v) => fireEvent.change(screen.getByPlaceholderText(ph), { target: { value: v } })

beforeEach(() => { vi.clearAllMocks() })
afterEach(cleanup)

describe('InfoPage 编辑基本信息', () => {
  const openEdit = () => fireEvent.click(screen.getByText('✎ 编辑信息'))

  it('点「编辑信息」弹出表单，预填当前信息', async () => {
    await renderInfo({ event: EV({ artist: 'PPW', city: '曼谷' }) })
    openEdit()
    expect(screen.getByText('✎ 编辑演唱会信息')).toBeTruthy()
    expect(screen.getByDisplayValue('PPW')).toBeTruthy()       // artist 预填
    expect(screen.getByDisplayValue('曼谷')).toBeTruthy()       // city 预填
  })

  it('改艺人名保存 → 调 updateEvent 带改动、并回调 onUpdated', async () => {
    const onUpdated = vi.fn()
    await renderInfo({ event: EV({ artist: 'PPW' }), onUpdated })
    openEdit()
    fireEvent.change(screen.getByDisplayValue('PPW'), { target: { value: 'PPW曼谷' } })
    await act(async () => { fireEvent.click(screen.getByText('保存')) })
    expect(updateEvent).toHaveBeenCalledWith(1, expect.objectContaining({ artist: 'PPW曼谷' }))
    expect(onUpdated).toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByText('✎ 编辑演唱会信息')).toBeNull())  // 保存后关闭
  })

  it('艺人名清空 → 不调 updateEvent，提示必填', async () => {
    await renderInfo({ event: EV({ artist: 'PPW' }) })
    openEdit()
    fireEvent.change(screen.getByDisplayValue('PPW'), { target: { value: '  ' } })
    await act(async () => { fireEvent.click(screen.getByText('保存')) })
    expect(updateEvent).not.toHaveBeenCalled()
    expect(screen.getByText('艺人/团体必填')).toBeTruthy()
  })
})

describe('InfoPage 官方海报补传入口', () => {
  it('座位图区域提供补传按钮并回调当前场次', async () => {
    const onAddPoster = vi.fn()
    await renderInfo({ event: EV(), onDeleted: vi.fn(), onUpdated: vi.fn(), onAddPoster })
    fireEvent.click(screen.getByRole('button', { name: '＋补传官方海报' }))
    expect(onAddPoster).toHaveBeenCalledTimes(1)
  })
})

describe('InfoPage 删除整场：确认门槛', () => {
  it('如实列出删除影响面（别让用户不知道自己在删什么）', async () => {
    await renderInfo({ event: EV() })
    const zone = screen.getByText('危险操作').closest('.card')
    expect(zone.textContent).toContain('136')      // 报价快照
    expect(zone.textContent).toContain('42')       // 原价基准
    expect(zone.textContent).toContain('7')        // 关注位置
    expect(zone.textContent).toContain('没有备份')  // 删了就没了，必须说清
  })

  it('没手打艺人名 → 永久删除按钮禁用', async () => {
    await renderInfo({ event: EV() })
    openConfirm()
    expect(screen.getByText('永久删除').disabled).toBe(true)
  })

  it('打错名字 → 仍然禁用（防止删错场次）', async () => {
    await renderInfo({ event: EV() })
    openConfirm()
    typeName('PPW', 'TXT')
    expect(screen.getByText('永久删除').disabled).toBe(true)
  })

  it('打对名字 → 点亮，点击后调 deleteEvent 并把结果交给 onDeleted', async () => {
    const onDeleted = vi.fn()
    await renderInfo({ event: EV(), onDeleted })
    openConfirm()
    typeName('PPW', 'PPW')
    const btn = screen.getByText('永久删除')
    expect(btn.disabled).toBe(false)
    await act(async () => { fireEvent.click(btn) })
    expect(deleteEvent).toHaveBeenCalledWith(1)
    expect(onDeleted.mock.calls[0][0]).toBe(1)                   // 被删的 event id
    expect(onDeleted.mock.calls[0][1].deleted.listings).toBe(1)  // 后端结果透传
  })
})

describe('InfoPage 删除整场：卡死回归（用户实测踩到的）', () => {
  // 现象：删掉 PPW 后再点删除下一场，按钮一进来就转圈、取消也点不动。
  // 根因：删成功后组件不卸载（只换 event 属性），而 deleting 只在失败分支重置 → 永远停在 true。
  it('删成功后切到另一场 → 按钮不再转圈，可以正常再删', async () => {
    const onDeleted = vi.fn()
    const u = await renderInfo({ event: EV(), onDeleted })
    openConfirm()
    typeName('PPW', 'PPW')
    await act(async () => { fireEvent.click(screen.getByText('永久删除')) })
    expect(onDeleted).toHaveBeenCalled()

    // 父组件切到剩下的那一场（组件不卸载，只是换 props）
    await switchEvent(u, { event: EV({ id: 2, artist: 'TXT', tier_count: 123 }), onDeleted })

    expect(screen.queryByText('永久删除')).toBeNull()   // 确认区应已收起
    openConfirm()
    const btn = screen.getByText('永久删除')
    expect(btn.querySelector('.spin')).toBeNull()      // ← 回归点：不该一进来就转圈
    typeName('TXT', 'TXT')
    expect(btn.disabled).toBe(false)                   // ← 回归点：能真的点下去
  })

  it('切换场次时不把上一场打好的确认名带过去', async () => {
    const u = await renderInfo({ event: EV() })
    openConfirm()
    typeName('PPW', 'PPW')
    await switchEvent(u, { event: EV({ id: 2, artist: 'TXT' }) })
    openConfirm()
    // 输入框应是空的，而不是残留 'PPW'（否则可能一键删错场）
    expect(screen.getByPlaceholderText('TXT').value).toBe('')
  })

  it('请求卡住时，取消依然可点（不会被转圈锁死）', async () => {
    deleteEvent.mockImplementationOnce(() => new Promise(() => {}))   // 永不返回
    await renderInfo({ event: EV() })
    openConfirm()
    typeName('PPW', 'PPW')
    await act(async () => { fireEvent.click(screen.getByText('永久删除')) })

    const cancel = screen.getByText('取消')
    expect(cancel.disabled).toBe(false)
    fireEvent.click(cancel)
    expect(screen.queryByText('永久删除')).toBeNull()   // 能退出来
  })

  it('删除失败 → 显示错误、停止转圈，可以重试', async () => {
    deleteEvent.mockImplementationOnce(() => Promise.reject(new Error('数据库锁住了')))
    await renderInfo({ event: EV() })
    openConfirm()
    typeName('PPW', 'PPW')
    await act(async () => { fireEvent.click(screen.getByText('永久删除')) })
    await waitFor(() => expect(screen.getByText('数据库锁住了')).toBeTruthy())
    const btn = screen.getByText('永久删除')
    expect(btn.querySelector('.spin')).toBeNull()
    expect(btn.disabled).toBe(false)
  })
})

describe('InfoPage 报价截图校对（原价互校）', () => {
  const SUG = (over = {}) => ({
    section: 'A4', quote_face: 6500, votes: 3, total: 3, tier_faces: [5500],
    kind: 'mismatch', confident: true, multi_tier: false,
    evidence: [{ listing_id: 42, upload_id: 7, face_price: 6500, seller_label: '橙色表', source_excerpt: 'A4 6500', source_bbox: null }],
    ...over,
  })

  it('无建议时整块不渲染（无事不扰）', async () => {
    await renderInfo({ event: EV() })
    expect(screen.queryByText(/报价截图校对/)).toBeNull()
  })

  it('mismatch 建议：显示票数/两边价格，点采纳调 applyFaceFix', async () => {
    getFaceCheck.mockResolvedValueOnce({ suggestions: [SUG()] })
    await renderInfo({ event: EV() })
    expect(screen.getByText(/报价截图校对/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('采纳 6500')) })
    expect(applyFaceFix).toHaveBeenCalledWith(1, [{ section: 'A4', face_price: 6500 }])
  })

  it('孤证保留存疑提醒，但允许用户人工采纳', async () => {
    getFaceCheck.mockResolvedValueOnce({ suggestions: [SUG({ votes: 1, total: 1, confident: false })] })
    await renderInfo({ event: EV() })
    expect(screen.getByText(/存疑/)).toBeTruthy()
    await act(async () => { fireEvent.click(screen.getByText('仍采纳 6500')) })
    expect(applyFaceFix).toHaveBeenCalledWith(1, [{ section: 'A4', face_price: 6500 }])
  })

  it('一区多价标人工核对，不给一键采纳', async () => {
    getFaceCheck.mockResolvedValueOnce({ suggestions: [SUG({ multi_tier: true, tier_faces: [198000, 154000] })] })
    await renderInfo({ event: EV() })
    expect(screen.getByText(/多档票价/)).toBeTruthy()
    expect(screen.queryByText('采纳 6500')).toBeNull()
  })
})

describe('InfoPage 待核对原价（报价截图自动 seed）', () => {
  const TIER = (over = {}) => ({
    id: 11, event_id: 1, section: 'B2', face_price: 7900, currency: 'THB',
    provisional: 1, source_excerpt: '自动·来自报价截图(3 条一致)', ...over,
  })

  it('无 provisional 档时不渲染待核对块（无事不扰）', async () => {
    getTiers.mockResolvedValueOnce([TIER({ provisional: 0 })])
    await renderInfo({ event: EV() })
    expect(screen.queryByText(/待核对原价/)).toBeNull()
  })

  it('有 provisional 档：表里标「待核对」badge + 出现待核对块', async () => {
    getTiers.mockResolvedValueOnce([TIER()])
    await renderInfo({ event: EV() })
    expect(screen.getByText('待核对')).toBeTruthy()            // 票价种类表内的 badge
    expect(screen.getByText(/待核对原价/)).toBeTruthy()         // 待核对块标题
    expect(screen.getByText('全部确认无误')).toBeTruthy()
  })

  it('点「全部确认无误」调 reviewTiers 并重拉 tiers', async () => {
    getTiers.mockResolvedValueOnce([TIER()])   // 首屏
    getTiers.mockResolvedValueOnce([TIER({ provisional: 0 })])  // 确认后重拉
    await renderInfo({ event: EV() })
    await act(async () => { fireEvent.click(screen.getByText('全部确认无误')) })
    expect(reviewTiers).toHaveBeenCalledWith(1)
    await waitFor(() => expect(screen.queryByText('全部确认无误')).toBeNull())
  })

  it('逐个确认调 patchTier(provisional:0)', async () => {
    getTiers.mockResolvedValueOnce([TIER()])
    getTiers.mockResolvedValueOnce([TIER({ provisional: 0 })])
    await renderInfo({ event: EV() })
    await act(async () => { fireEvent.click(screen.getByText('✓ 确认')) })
    expect(patchTier).toHaveBeenCalledWith(11, { provisional: 0 })
  })

  it('删除调 deleteTier', async () => {
    getTiers.mockResolvedValueOnce([TIER()])
    getTiers.mockResolvedValueOnce([])
    await renderInfo({ event: EV() })
    await act(async () => { fireEvent.click(screen.getByText('✕ 删')) })
    expect(deleteTier).toHaveBeenCalledWith(11)
  })

  // 回归：真实白屏 bug —— 多个待核对档时确认其中一个，块不卸载，会去渲染 {tierMsg}。
  // 若 fn 返回的是 patchTier 的响应对象（非字符串），渲染对象即崩溃白屏。
  // 用两个档触发（单档确认后块卸载，object 永不渲染，测不出来）。
  it('回归：多个待核对时逐个确认不白屏，且提示是字符串', async () => {
    getTiers.mockResolvedValueOnce([TIER({ id: 11, section: 'A1' }), TIER({ id: 12, section: 'A2' })])
    getTiers.mockResolvedValueOnce([TIER({ id: 11, section: 'A1', provisional: 0 }), TIER({ id: 12, section: 'A2' })])
    await renderInfo({ event: EV() })
    expect(screen.getAllByText('✓ 确认').length).toBe(2)
    await act(async () => { fireEvent.click(screen.getAllByText('✓ 确认')[0]) })
    // 没白屏：A2 的待核对块仍在，且提示是字符串（不是被当作 React child 的对象）
    expect(screen.getByText(/待核对原价/)).toBeTruthy()
    expect(screen.getByText('✓ A1 原价已确认')).toBeTruthy()
  })
})

describe('InfoPage 校对档位（feat-024：3a 拖拽/改名/删，3b 归到某档）', () => {
  // A1(VIP 2480) / F102(无票种 2480，错标副本) / B1(A Reserve 1980)
  // buildTierBuckets 顺序：VIP(2480)=idx0、—(2480 F102)=idx1、A Reserve(1980)=idx2
  const T2 = [
    { id: 21, section: 'A1', face_price: 2480, tier_name: 'VIP', provisional: 0 },
    { id: 22, section: 'F102', face_price: 2480, tier_name: null, provisional: 0 },
    { id: 23, section: 'B1', face_price: 1980, tier_name: 'A Reserve', provisional: 0 },
  ]
  beforeEach(() => { getTiers.mockResolvedValue(T2) })

  const enterEdit = async () => { await act(async () => { fireEvent.click(screen.getByText('✎ 校对档位')) }) }
  const tbuckets = () => [...document.querySelectorAll('.tier-bucket')]
  const tpills = () => [...document.querySelectorAll('.tier-edit .pill')]
  const tpill = (name) => tpills().find((p) => p.textContent.replace('✕', '').replace('待核对', '').trim() === name)
  function layoutT() {
    tbuckets().forEach((el, i) => {
      el.getBoundingClientRect = () => ({ left: i * 200, right: i * 200 + 200, top: 0, bottom: 100, x: i * 200, y: 0, width: 200, height: 100 })
    })
  }

  it('拖 F102 到 VIP 档 → patchTier 改 face_price + tier_name', async () => {
    await renderInfo({ event: EV() })
    await enterEdit()
    const container = document.querySelector('.tier-edit')
    layoutT()
    fireEvent.pointerDown(tpill('F102'), { clientX: 250, clientY: 50 })   // idx1
    fireEvent.pointerMove(container, { clientX: 50, clientY: 50 })         // idx0 = VIP
    fireEvent.pointerUp(container)
    await waitFor(() => expect(patchTier).toHaveBeenCalledWith(22, { face_price: 2480, tier_name: 'VIP' }))
  })

  it('按住 Alt 拖 F102 到 VIP 档 → addTier 复制一条（不改原行）', async () => {
    await renderInfo({ event: EV() })
    await enterEdit()
    const container = document.querySelector('.tier-edit')
    layoutT()
    fireEvent.pointerDown(tpill('F102'), { clientX: 250, clientY: 50 })
    fireEvent.pointerMove(container, { clientX: 50, clientY: 50 })
    fireEvent.pointerUp(container, { altKey: true })
    await waitFor(() => expect(addTier).toHaveBeenCalledWith({ event_id: 1, section: 'F102', face_price: 2480, tier_name: 'VIP' }))
    expect(patchTier).not.toHaveBeenCalled()
  })

  it('点区块改名 F102→102 → patchTier(section)', async () => {
    await renderInfo({ event: EV() })
    await enterEdit()
    await act(async () => { fireEvent.click(tpill('F102')) })
    const input = document.querySelector('.tier-edit input')
    fireEvent.change(input, { target: { value: '102' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    await waitFor(() => expect(patchTier).toHaveBeenCalledWith(22, { section: '102' }))
  })

  it('改名撞已有区 A1 → 确认后合并（deleteTier 掉这条）', async () => {
    window.confirm = vi.fn(() => true)
    await renderInfo({ event: EV() })
    await enterEdit()
    await act(async () => { fireEvent.click(tpill('F102')) })
    const input = document.querySelector('.tier-edit input')
    fireEvent.change(input, { target: { value: 'A1' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(window.confirm).toHaveBeenCalled()
    await waitFor(() => expect(deleteTier).toHaveBeenCalledWith(22))
    expect(patchTier).not.toHaveBeenCalled()
  })

  it('✕ 删区块 → 确认后 deleteTier', async () => {
    window.confirm = vi.fn(() => true)
    await renderInfo({ event: EV() })
    await enterEdit()
    await act(async () => { fireEvent.click(tpill('F102').querySelector('button')) })
    await waitFor(() => expect(deleteTier).toHaveBeenCalledWith(22))
  })

  it('3b 校对块「归到某档」→ addTier 把缺失区归到选中档', async () => {
    getFaceCheck.mockResolvedValueOnce({ suggestions: [{ section: 'FLOOR', kind: 'missing', votes: 1, quote_face: 2480, total: 1, confident: false, evidence: [] }] })
      .mockResolvedValueOnce({ suggestions: [] })
    await renderInfo({ event: EV() })
    const select = screen.getByRole('combobox')   // 归到某档（此页唯一下拉）
    await act(async () => { fireEvent.change(select, { target: { value: '0' } }) })   // idx0 = VIP 2480
    await waitFor(() => expect(addTier).toHaveBeenCalledWith({ event_id: 1, section: 'FLOOR', face_price: 2480, tier_name: 'VIP' }))
  })

  it('新增档位 → addTier 写入分区、票种名和原价', async () => {
    await renderInfo({ event: EV() })
    await enterEdit()
    fireEvent.click(screen.getByText('＋ 新增档位'))
    fireEvent.change(screen.getByLabelText('分区 *'), { target: { value: 'C1,C2' } })
    fireEvent.change(screen.getByLabelText('票种名'), { target: { value: 'B Reserve' } })
    fireEvent.change(screen.getByLabelText(/原价/), { target: { value: '1280' } })
    await act(async () => { fireEvent.click(screen.getByText('保存新增')) })
    await waitFor(() => expect(addTier).toHaveBeenCalledWith({ event_id: 1, section: 'C1,C2', face_price: 1280, tier_name: 'B Reserve' }))
  })

  it('修改现有档位 → 该档所有分区统一更新票种名和原价', async () => {
    const vip2 = { id: 24, section: 'A2', face_price: 2480, tier_name: 'VIP', provisional: 0 }
    getTiers.mockResolvedValueOnce([...T2, vip2])
    await renderInfo({ event: EV() })
    await enterEdit()
    fireEvent.click(screen.getAllByText('✎ 修改档位')[0])
    expect(screen.getByLabelText('票种名').closest('.tier-bucket')).toBe(tbuckets()[0])
    fireEvent.change(screen.getByLabelText('票种名'), { target: { value: 'VVIP' } })
    fireEvent.change(screen.getByLabelText(/原价/), { target: { value: '2680' } })
    await act(async () => { fireEvent.click(screen.getByText('保存修改')) })
    await waitFor(() => expect(patchTier).toHaveBeenCalledTimes(2))
    expect(patchTier).toHaveBeenCalledWith(21, { face_price: 2680, tier_name: 'VVIP' })
    expect(patchTier).toHaveBeenCalledWith(24, { face_price: 2680, tier_name: 'VVIP' })
  })
})
