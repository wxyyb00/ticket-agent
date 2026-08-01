/** @vitest-environment jsdom */
import { describe, it, expect, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import WishPool from '../components/WishPool.jsx'
import { groupTiers } from '../components/RankPage.jsx'

// WishPool 是受控组件：用个小壳子托住 state，才能测「改完之后长什么样」
function Harness({ initial = [], options = ['A1', 'A2', 'B1', 'SM'], groups = [] }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <WishPool value={value} onChange={setValue} options={options} groups={groups} />
      {/* 把当前顺序暴露出来，断言优先级用 */}
      <div data-testid="order">{value.map((w) => w.section).join(',')}</div>
      <div data-testid="rowmax">{value.map((w) => `${w.section}:${w.row_max || '-'}`).join(',')}</div>
    </>
  )
}

const order = () => screen.getByTestId('order').textContent
const chips = () => [...document.querySelectorAll('.wish-chip')]
const addByPicker = (sec) => fireEvent.change(screen.getByRole('combobox'), { target: { value: sec } })

// jsdom 里所有元素的 getBoundingClientRect 都是 0，拖拽命中判定会失效。
// 给每个方块喂一段互不重叠的横向坐标，模拟真实排布。
function layoutChips(width = 100, height = 40) {
  chips().forEach((el, i) => {
    el.getBoundingClientRect = () => ({
      left: i * width, right: (i + 1) * width, top: 0, bottom: height,
      x: i * width, y: 0, width, height,
    })
  })
}
// 把第 from 个方块拖到第 to 个方块的位置上
function dragChip(from, to, width = 100) {
  layoutChips(width)
  const pool = document.querySelector('.wish-pool')
  fireEvent.pointerDown(chips()[from])
  fireEvent.pointerMove(pool, { clientX: to * width + width / 2, clientY: 20 })
  fireEvent.pointerUp(pool)
}

afterEach(cleanup)

describe('WishPool 许愿池：增删', () => {
  it('空池给出引导，说明顺序即优先级', () => {
    render(<Harness />)
    expect(document.querySelector('.wish-pool').textContent).toContain('越靠前越想要')
  })

  it('从候选里选一个 → 进池子，带序号 1', () => {
    render(<Harness />)
    addByPicker('A2')
    expect(order()).toBe('A2')
    expect(chips()).toHaveLength(1)
    expect(within(chips()[0]).getByText('1')).toBeTruthy()
  })

  it('已在池里的区不再出现在候选下拉里（避免重复添加）', () => {
    render(<Harness initial={[{ section: 'A2', row_max: '' }]} />)
    const opts = [...screen.getByRole('combobox').querySelectorAll('option')].map((o) => o.value)
    expect(opts).not.toContain('A2')
    expect(opts).toContain('A1')
  })

  it('手打回车也能加，且自动大写归一', () => {
    render(<Harness />)
    const free = screen.getByPlaceholderText('或手打区名，回车')
    fireEvent.keyDown(free, { key: 'Enter', target: { value: 'b1' } })
    expect(order()).toBe('B1')
  })

  it('手打复合写法会被拆开（和后端同一套规则）', () => {
    render(<Harness />)
    const free = screen.getByPlaceholderText('或手打区名，回车')
    fireEvent.keyDown(free, { key: 'Enter', target: { value: 'F2,F7' } })
    expect(order()).toBe('F2,F7')
    expect(chips()).toHaveLength(2)
  })

  it('✕ 把区移出池子，剩下的序号重排', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }, { section: 'B1' }]} />)
    fireEvent.click(within(chips()[0]).getByTitle('移出池子'))
    expect(order()).toBe('A2,B1')
    expect(within(chips()[0]).getByText('1')).toBeTruthy()   // A2 递补成第 1
  })
})

describe('WishPool 许愿池：顺序即优先级', () => {
  it('序号按位置显示 1/2/3', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }, { section: 'B1' }]} />)
    expect(chips().map((c) => c.querySelector('.wish-rank').textContent)).toEqual(['1', '2', '3'])
  })

  it('把第 1 个拖到第 3 个位置 → 顺序真的变了（优先级随之改变）', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }, { section: 'B1' }]} />)
    expect(order()).toBe('A1,A2,B1')
    dragChip(0, 2)
    expect(order()).toBe('A2,B1,A1')
  })

  it('把最后一个拖到最前 → 成为第1志愿', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }, { section: 'B1' }]} />)
    dragChip(2, 0)
    expect(order()).toBe('B1,A1,A2')
  })

  it('拖到自己身上 → 顺序不变（不该抖动）', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }]} />)
    dragChip(1, 1)
    expect(order()).toBe('A1,A2')
  })

  it('没按下就移动 → 什么都不该发生', () => {
    render(<Harness initial={[{ section: 'A1' }, { section: 'A2' }]} />)
    layoutChips()
    fireEvent.pointerMove(document.querySelector('.wish-pool'), { clientX: 150, clientY: 20 })
    expect(order()).toBe('A1,A2')
  })
})

describe('WishPool 许愿池：一键加整档', () => {
  const GROUPS = [
    { name: '内场', price: 7900, sections: ['A1', 'A2', 'SM'] },
    { name: '看台', price: 5500, sections: ['B1'] },
  ]
  // 有 groups 时会多出一个下拉；第 2 个 combobox = 加整档
  const groupSelect = () => screen.getAllByRole('combobox')[1]

  it('选一个档 → 该档所有区一次性进池（按组内顺序）', () => {
    render(<Harness groups={GROUPS} />)
    fireEvent.change(groupSelect(), { target: { value: '0' } })   // 内场 7900
    expect(order()).toBe('A1,A2,SM')
    expect(chips()).toHaveLength(3)
  })

  it('已加过的区不重复，只补没加的', () => {
    render(<Harness initial={[{ section: 'A2', row_max: '' }]} groups={GROUPS} />)
    fireEvent.change(groupSelect(), { target: { value: '0' } })
    expect(order()).toBe('A2,A1,SM')   // A2 已在，只补 A1/SM
  })

  it('没有 groups 就不渲染这个下拉（只剩选单个区的那个）', () => {
    render(<Harness />)
    expect(screen.getAllByRole('combobox')).toHaveLength(1)
  })
})

describe('groupTiers 按票种/原价归组', () => {
  it('同票种同价归一组，含该档所有区；按原价从高到低排', () => {
    const gs = groupTiers([
      { section: 'A1', tier_name: '内场', face_price: 7900 },
      { section: 'A2', tier_name: '内场', face_price: 7900 },
      { section: 'B1', tier_name: '看台', face_price: 5500 },
    ])
    expect(gs.map((g) => g.price)).toEqual([7900, 5500])       // 贵的排前
    expect(gs[0]).toMatchObject({ name: '内场', sections: ['A1', 'A2'] })
    expect(gs[1]).toMatchObject({ name: '看台', sections: ['B1'] })
  })

  it('同价不同票种分成两组（VIP / MG 不合并）', () => {
    const gs = groupTiers([
      { section: 'F1', tier_name: 'VIP', face_price: 198000 },
      { section: 'F2', tier_name: 'MG', face_price: 198000 },
    ])
    expect(gs).toHaveLength(2)
    expect(gs.map((g) => g.name).sort()).toEqual(['MG', 'VIP'])
  })

  it('没票种名退回 section_type；没区的行跳过', () => {
    const gs = groupTiers([
      { section: 'S1', section_type: '看台', face_price: 3000 },
      { section: null, tier_name: '内场', face_price: 7900 },
    ])
    expect(gs).toHaveLength(1)
    expect(gs[0]).toMatchObject({ name: '看台', sections: ['S1'] })
  })
})

describe('WishPool 许愿池：排数上限', () => {
  it('点区名展开设置，填了之后方块上显示 ≤N排', () => {
    render(<Harness initial={[{ section: 'A2', row_max: '' }]} />)
    fireEvent.click(chips()[0].querySelector('.wish-name'))
    const input = screen.getByPlaceholderText('不限')
    fireEvent.change(input, { target: { value: '5' } })
    expect(screen.getByTestId('rowmax').textContent).toBe('A2:5')
    expect(chips()[0].textContent).toContain('≤5排')
  })

  it('再点一次收起设置', () => {
    render(<Harness initial={[{ section: 'A2', row_max: '' }]} />)
    const name = chips()[0].querySelector('.wish-name')
    fireEvent.click(name)
    expect(screen.queryByPlaceholderText('不限')).toBeTruthy()
    fireEvent.click(name)
    expect(screen.queryByPlaceholderText('不限')).toBeNull()
  })
})
