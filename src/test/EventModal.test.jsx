/** @vitest-environment jsdom */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import EventModal from '../components/EventModal.jsx'

vi.mock('../api.js', () => ({
  createEvent: vi.fn(() => Promise.resolve({ id: 1 })),
}))
import { createEvent } from '../api.js'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('EventModal required fields', () => {
  it('does not create without currency and sends its default FX after selection', async () => {
    render(<EventModal hasKey onClose={() => {}} onCreated={() => Promise.resolve()} />)
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'PPW' } })

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /创建/ })) })
    expect(screen.getByText('\u7968\u9762\u5e01\u79cd\u5fc5\u9009')).toBeTruthy()
    expect(createEvent).not.toHaveBeenCalled()

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'THB' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /创建/ })) })
    expect(createEvent).toHaveBeenCalledWith(expect.objectContaining({
      face_currency: 'THB',
      face_fx_to_cny: 0.21,
    }))
  })

})

// ── 海报入口已从「新建演唱会」移到【概览】页 ──
describe('新建演唱会只管建场', () => {
  it('填完必填点「创建」→ 直接建好并关窗，不出现上传海报的界面', async () => {
    const onCreated = vi.fn(() => Promise.resolve())
    const onClose = vi.fn()
    render(<EventModal hasKey onClose={onClose} onCreated={onCreated} />)
    fireEvent.change(screen.getByPlaceholderText('如 POND PHUWIN'), { target: { value: 'PPW' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'CNY' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /创建/ })) })

    expect(createEvent).toHaveBeenCalled()
    expect(onCreated).toHaveBeenCalledWith(1)   // 建完切到新场次
    expect(onClose).toHaveBeenCalled()          // 并且直接收尾
    // 弹窗里不该再出现任何海报相关界面（海报入口只在【概览】页）
    expect(document.querySelector('input[type="file"]')).toBeNull()
    expect(screen.queryByText(/海报/)).toBeNull()
  })

})
