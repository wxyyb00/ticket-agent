import { useRef, useState } from 'react'
// 与后端同一份拆分规则（零依赖纯函数），别抄第二套
import { splitSections } from '../../server/lib/normalize.mjs'

// 许愿池：把想要的区丢进池子，**从左到右 = 优先级从高到低**，拖动小方块即可改顺序。
// 拖拽用 Pointer Events：鼠标和触屏走同一套代码，不引第三方拖拽库
// （HTML5 draggable 在手机上根本不触发，所以没用它）。
export default function WishPool({ value, onChange, options = [], groups = [] }) {
  const [pick, setPick] = useState('')
  const [openIdx, setOpenIdx] = useState(null)   // 展开设置"排数上限"的那个
  const [dragIdx, setDragIdx] = useState(null)
  const chipRefs = useRef([])

  // 手打可能是 "F2,F7" 或 "F1-F8"，按后端同一套规则拆开，
  // 否则会存成一个匹配不到任何挂单的假区名。
  const add = (raw) => {
    const secs = splitSections(raw).filter((s) => !value.some((w) => w.section === s))
    if (!secs.length) return
    onChange([...value, ...secs.map((s) => ({ section: s, row_max: '' }))])
    setPick('')
  }
  const remove = (i) => {
    onChange(value.filter((_, j) => j !== i))
    setOpenIdx(null)
  }
  // 一键把某个价位档/票种的所有区加进池子（复用 add 的拆分+去重）。
  const addGroup = (g) => { if (g?.sections?.length) add(g.sections.join(',')) }
  // 组还剩几个区没加（全加过就把该选项禁掉）
  const groupRemaining = (g) => g.sections.filter((s) => !value.some((w) => w.section === s)).length
  const groupLabel = (g) => {
    const head = `${g.name ? g.name + ' · ' : ''}${g.price != null ? '¥' + g.price : '未定价'}`
    const left = groupRemaining(g)
    return `${head}（${g.sections.length} 个区${left < g.sections.length ? `，剩 ${left} 个可加` : ''}）`
  }
  const setRowMax = (i, v) => onChange(value.map((w, j) => (j === i ? { ...w, row_max: v } : w)))

  const move = (from, to) => {
    if (from === to || to < 0 || to >= value.length) return
    const next = [...value]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    onChange(next)
  }

  // 拖动中：看指针落在哪个 chip 的中线哪一侧，实时换位
  function onPointerMove(e) {
    if (dragIdx == null) return
    const x = e.clientX, y = e.clientY
    for (let j = 0; j < chipRefs.current.length; j++) {
      const el = chipRefs.current[j]
      if (!el || j === dragIdx) continue
      const r = el.getBoundingClientRect()
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        move(dragIdx, j)
        setDragIdx(j)
        return
      }
    }
  }

  const freeInput = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(e.target.value); e.target.value = '' } }

  return (
    <div>
      <div className="row" style={{ gap: 8, marginBottom: 10 }}>
        <select className="inp" style={{ maxWidth: 190 }} value={pick}
          onChange={(e) => { add(e.target.value); }}>
          <option value="">＋ 选一个区加进池子</option>
          {options.filter((s) => !value.some((w) => w.section === s)).map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <input className="inp" style={{ maxWidth: 150 }} placeholder="或手打区名，回车" onKeyDown={freeInput} />
      </div>

      {/* 一键加整档：按价位/票种把该档的所有区一次性丢进池子。value 恒为空 → 选完即复位、只当动作用 */}
      {groups.length > 0 && (
        <div className="row" style={{ gap: 8, marginBottom: 10 }}>
          <select className="inp" style={{ maxWidth: 300 }} value=""
            onChange={(e) => { const g = groups[Number(e.target.value)]; if (g) addGroup(g) }}>
            <option value="">＋ 按价位/票种，一键加整档的所有区</option>
            {groups.map((g, i) => (
              <option key={i} value={i} disabled={groupRemaining(g) === 0}>{groupLabel(g)}</option>
            ))}
          </select>
        </div>
      )}

      <div className={`wish-pool${value.length === 0 ? ' empty-pool' : ''}`}
        onPointerMove={onPointerMove}
        onPointerUp={() => setDragIdx(null)}
        onPointerCancel={() => setDragIdx(null)}>
        {value.length === 0 && (
          <div className="muted" style={{ padding: '6px 2px' }}>
            池子是空的。上面选几个想要的区扔进来，<b>越靠前越想要</b>，拖动可以换顺序。
          </div>
        )}
        {value.map((w, i) => (
          <div key={w.section}
            ref={(el) => (chipRefs.current[i] = el)}
            className={`wish-chip${dragIdx === i ? ' dragging' : ''}${openIdx === i ? ' open' : ''}`}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); setDragIdx(i) }}
            title="拖动排序；点一下设排数上限">
            <span className="wish-rank">{i + 1}</span>
            <span className="wish-name" onClick={() => setOpenIdx(openIdx === i ? null : i)}>
              {w.section}
              {w.row_max ? <em className="wish-row">≤{w.row_max}排</em> : null}
            </span>
            <button onClick={(e) => { e.stopPropagation(); remove(i) }} title="移出池子">✕</button>
          </div>
        ))}
      </div>

      {openIdx != null && value[openIdx] && (
        <div className="row" style={{ marginTop: 10, gap: 8 }}>
          <span className="muted"><b>{value[openIdx].section}</b> 只要前</span>
          <input className="inp" style={{ width: 80 }} type="number" min="1" placeholder="不限"
            value={value[openIdx].row_max} onChange={(e) => setRowMax(openIdx, e.target.value)} />
          <span className="muted">排（留空 = 不限；填了会排除排数认不出的挂单）</span>
          <button className="btn sm ghost" onClick={() => setOpenIdx(null)}>收起</button>
        </div>
      )}
    </div>
  )
}
