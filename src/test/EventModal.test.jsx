/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import EventModal, { moveSection, copySection } from '../components/EventModal.jsx'

vi.mock('../api.js', () => ({
  createEvent: vi.fn(() => Promise.resolve({ id: 1 })),
  parsePoster: vi.fn(),
  confirmTiers: vi.fn(() => Promise.resolve({})),
  deleteUpload: vi.fn(() => Promise.resolve({})),
}))
import { createEvent, parsePoster } from '../api.js'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('EventModal required fields', () => {
  it('does not create without currency and sends its default FX after selection', async () => {
    render(<EventModal hasKey onClose={() => {}} onCreated={() => Promise.resolve()} />)
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'PPW' } })

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /\u4e0b\u4e00\u6b65/ })) })
    expect(screen.getByText('\u7968\u9762\u5e01\u79cd\u5fc5\u9009')).toBeTruthy()
    expect(createEvent).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'THB' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /\u4e0b\u4e00\u6b65/ })) })
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      face_currency: 'THB',
      face_fx_to_cny: 0.21,
    }))
  })

})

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
  parsePoster.mockResolvedValueOnce({
    poster_upload_id: 7, poster_uploads: [], warnings: [],
    tiers: [
      { section: 'A1', face_price: 100, tier_name: '内场' },
      { section: 'A2', face_price: 100, tier_name: '内场' },
      { section: 'B1', face_price: 200, tier_name: '看台' },
    ], legend: [], event_info: null, filled: {},
  })
  render(<EventModal hasKey onClose={() => {}} onCreated={() => Promise.resolve()} />)
  fireEvent.change(screen.getByPlaceholderText('如 POND PHUWIN'), { target: { value: 'PPW' } })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CNY' } })
  await act(async () => { fireEvent.click(screen.getByText(/下一步/)) })
  const fileInput = document.querySelector('input[type="file"]')
  await act(async () => { fireEvent.change(fileInput, { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } }) })
  await waitFor(() => expect(document.querySelectorAll('.bucket').length).toBe(2))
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

describe('EventModal 确认页拖拽改档', () => {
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
