// 票价档位编辑器：一档一块，档内是区 chip，可拖拽改档 / 多选批量归位 / ＋区 / 改价改名。
//
// **两个地方共用同一套交互**（用户脑子里只有一件事：「这个区应该是哪个价」，不该分场景学两遍）：
//   1. 海报解析后的首次确认（PosterPanel）
//   2. 概览页事后「✎ 校对档位」（InfoPage）——含把「待核对原价」并进来，用 🕓 标出
//
// 本组件**不碰接口**：只吃 buckets、吐 buckets，保存由调用方决定怎么落库。
import { useState } from 'react'
// 直接用后端那份纯函数（零依赖），避免前后端两套拆分规则漂移
import { splitSections } from '../../server/lib/normalize.mjs'
import { usePointerDrag } from '../lib/usePointerDrag.js'

// 把某个区从 fromIdx 档移到 toIdx 档（拖拽改档用）。纯函数，可单测。
// 单区精确移动：一区多价时按 fromIdx 定位，不会误动另一档里的同名区；目标档已有则不重复。
export function moveSection(buckets, fromIdx, section, toIdx) {
  if (fromIdx === toIdx || !buckets[fromIdx] || !buckets[toIdx]) return buckets
  const next = buckets.map((b, i) => (i === fromIdx ? { ...b, sections: b.sections.filter((s) => s !== section) } : b))
  if (!next[toIdx].sections.includes(section)) next[toIdx] = { ...next[toIdx], sections: [...next[toIdx].sections, section] }
  return next
}

// 把某个区**复制**到 toIdx 档（源档保留）。用于一区多价：某区合法属于两档、模型只识别出一档。
// 按住 Alt 拖 = 复制。纯函数，可单测。
export function copySection(buckets, section, toIdx) {
  if (!buckets[toIdx] || buckets[toIdx].sections.includes(section)) return buckets
  return buckets.map((b, i) => (i === toIdx ? { ...b, sections: [...b.sections, section] } : b))
}

// 档桶 → 后端 /api/event-tiers/confirm 要的 tiers（一区一条）。丢弃没有区的空桶。
// 带上 poster_upload_id：概览页「校对档位」是把已入库的档整表重写回来，
// 不带就会把各档到海报的溯源关联抹平。
export function bucketsToTiers(buckets) {
  const out = []
  for (const b of buckets || []) {
    for (const s of b.sections) {
      out.push({
        section: s,
        face_price: b.price === '' ? null : Number(b.price),
        tier_name: b.name || null,
        source_excerpt: b.source_excerpt || null,
        poster_upload_id: b.poster_upload_id ?? null,
      })
    }
  }
  return out
}

// DB 里的 event_tiers（一区一条）→ 编辑器档桶。按「价格|票种名」归组，与概览页展示一致。
// provisional：该档里只要有一条是报价表自动 seed 的待核对档，整档就标 🕓，提醒人工过目。
export function tiersToBuckets(tiers) {
  const m = new Map()
  for (const t of tiers || []) {
    const price = t.face_price ?? ''
    const name = t.tier_name || ''
    const key = `${price}|${name}`
    if (!m.has(key)) {
      m.set(key, {
        name, color: '', price,
        sections: [],
        source_excerpt: t.source_excerpt || '',
        poster_upload_id: t.poster_upload_id ?? null,
        provisional: false,
      })
    }
    const b = m.get(key)
    if (t.section && !b.sections.includes(t.section)) b.sections.push(t.section)
    if (t.provisional) b.provisional = true
    if (!b.poster_upload_id && t.poster_upload_id) b.poster_upload_id = t.poster_upload_id
  }
  return [...m.values()].sort((a, b) => (a.price === '' ? 1 : b.price === '' ? -1 : Number(b.price) - Number(a.price)))
}

export function countSections(buckets) {
  return (buckets || []).reduce((n, b) => n + b.sections.length, 0)
}

export default function TierEditor({
  buckets, setBuckets,
  posterUrls = [], onZoom,
  hint, saveLabel, onSave, onCancel, cancelLabel = '取消', saving = false,
}) {
  const [selected, setSelected] = useState(() => new Set())
  const [moveTo, setMoveTo] = useState('')
  const total = countSections(buckets)

  // 选中态的身份必须是「第几桶的哪个区」而非裸区代码：同一个区可以合法地出现在多个价格档
  // （一区多价位，如 TXT 的 F17 同时在 198000 和 154000）。用裸代码会让两档的 F17 串台。
  const selKey = (i, s) => `${i}:${s}`
  const clearSel = () => setSelected(new Set())

  const updBucket = (i, patch) => setBuckets(buckets.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  const setPrice = (i, v) => updBucket(i, { price: v })
  const removeSection = (i, s) => {
    updBucket(i, { sections: buckets[i].sections.filter((x) => x !== s) })
    setSelected((p) => { const n = new Set(p); n.delete(selKey(i, s)); return n })
  }
  // 手打也可能是 "F2,F7" 或 "F1-F8"，按后端同样的规则拆成多个 pill
  const addSection = (i, raw) => {
    const secs = splitSections(raw)
    if (!secs.length) return
    const add = secs.filter((s) => !buckets[i].sections.includes(s))
    if (add.length) updBucket(i, { sections: [...buckets[i].sections, ...add] })
  }
  const addBucket = () => setBuckets([...buckets, { name: '', color: '', price: '', sections: [], source_excerpt: '手动添加' }])
  // 删桶会让后面所有桶的下标前移，选中态（含下标）随即失效 → 直接清空，避免改错区。
  const removeBucket = (i) => { setBuckets(buckets.filter((_, j) => j !== i)); clearSel() }

  const toggleSel = (i, s) => setSelected((prev) => {
    const n = new Set(prev); const k = selKey(i, s)
    n.has(k) ? n.delete(k) : n.add(k); return n
  })
  const toggleBucketSel = (i) => setSelected((prev) => {
    const n = new Set(prev); const secs = buckets[i].sections
    const allIn = secs.length > 0 && secs.every((s) => n.has(selKey(i, s)))
    for (const s of secs) allIn ? n.delete(selKey(i, s)) : n.add(selKey(i, s))
    return n
  })

  // 把选中的区移到**指定下标**的档。
  // ⚠️ 必须按下标而非价格:同价不同票种是合法的(TXT 的 VIP 和 M&G 都是 198000),
  // 按价格找桶会把区塞进第一个同价桶 —— 用户点 M&G 结果进了 VIP。
  function moveSelectedToBucket(targetIdx) {
    if (selected.size === 0 || !buckets[targetIdx]) return
    const moved = [...new Set([...selected].map((k) => k.slice(k.indexOf(':') + 1)))]
    const next = buckets.map((b, i) => ({ ...b, sections: b.sections.filter((s) => !selected.has(selKey(i, s))) }))
    const merged = [...next[targetIdx].sections]
    for (const s of moved) if (!merged.includes(s)) merged.push(s)
    next[targetIdx] = { ...next[targetIdx], sections: merged }
    setBuckets(next)     // 保留空桶：用户刚建的空档不该被静默吃掉，提交时才丢弃
    clearSel()
  }

  // 手输一个新价格：有同价桶就并进去（此路径下用户表达的就是"按价格"），没有就新建一档
  function moveSelectedToPrice(priceRaw) {
    if (selected.size === 0) return
    const price = String(priceRaw).trim() === '' ? '' : Number(priceRaw)
    const ti = buckets.findIndex((b) => String(b.price) === String(price))
    if (ti >= 0) return moveSelectedToBucket(ti)
    const moved = [...new Set([...selected].map((k) => k.slice(k.indexOf(':') + 1)))]
    const next = buckets.map((b, i) => ({ ...b, sections: b.sections.filter((s) => !selected.has(selKey(i, s))) }))
    next.push({ name: '', color: '', price, sections: moved, source_excerpt: '批量设置' })
    setBuckets(next)
    clearSel()
  }

  function removeSelected() {
    if (selected.size === 0) return
    setBuckets(buckets.map((b, i) => ({ ...b, sections: b.sections.filter((s) => !selected.has(selKey(i, s))) })))
    clearSel()
  }

  // ── 拖拽改档：把区 chip 直接拖进目标价格档（复用共享 usePointerDrag）──────
  function onBucketDrop(data, overIdx, e) {
    if (overIdx === data.fromIdx) return
    if (e?.altKey) { setBuckets(copySection(buckets, data.section, overIdx)); return }
    setBuckets(moveSection(buckets, data.fromIdx, data.section, overIdx))
    setSelected((p) => { const n = new Set(p); n.delete(selKey(data.fromIdx, data.section)); return n })
  }
  const drag = usePointerDrag({ onDrop: onBucketDrop })

  return (
    <>
      <div className="section-title">票价档位（{total} 个区 / {buckets.length} 档）</div>
      <div className="muted" style={{ marginBottom: 12 }}>
        {hint || (<>
          每档可填<b>票种名</b>(VIP/MG/内场…)+原价+分区。<b>同价但不同票种</b>请分成两档；
          <b>一个区有多个价位</b>就把它同时放进多档。<b>点区标签可多选</b>再一次性挪到某档，
          或<b>直接把区拖进目标档</b>（<b>按住 Alt 拖 = 复制</b>）。少读的区用档内的「＋区」补上。
        </>)}
      </div>

      {selected.size > 0 && (
        <div className="batch-bar">
          <b>已选 {selected.size} 个区 → 移到：</b>
          {buckets.map((b, i) => (
            <button key={i} className="btn sm" onClick={() => moveSelectedToBucket(i)}>
              {b.name ? `${b.name} ` : ''}{b.price === '' ? '未定价' : `¥${b.price}`}
            </button>
          ))}
          <span className="muted">或新价</span>
          <input className="inp" style={{ width: 92 }} type="number" placeholder="如 4500" value={moveTo}
            onChange={(e) => setMoveTo(e.target.value)} />
          <button className="btn sm primary" disabled={moveTo === ''} onClick={() => { moveSelectedToPrice(moveTo); setMoveTo('') }}>移动</button>
          <div className="spacer" />
          <button className="btn sm ghost" onClick={removeSelected}>🗑 删除所选</button>
          <button className="btn sm ghost" onClick={clearSel}>清除选择</button>
        </div>
      )}

      <div className="poster-split">
        {posterUrls.length > 0 && (
          <div className="poster-pane">
            {posterUrls.map((u, i) => (
              <img key={i} className="poster-thumb" style={{ marginBottom: 8 }} src={u} alt={`海报${i + 1}`} onClick={() => onZoom?.(u)} />
            ))}
            <div className="muted" style={{ textAlign: 'center', marginTop: 2 }}>🔍 点击放大看色卡{posterUrls.length > 1 ? `（共 ${posterUrls.length} 张）` : ''}</div>
          </div>
        )}
        <div className="grow" {...drag.zoneProps}>
          {buckets.map((b, i) => (
            <div className={`bucket${drag.over === i && drag.dragging && drag.dragging.fromIdx !== i ? ' drop-target' : ''}`} key={i}
              ref={drag.targetRef(i)}>
              <div>
                <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>
                  票种名{b.color ? ` · ${b.color}` : ''}
                  {b.provisional ? <span className="badge warn" style={{ marginLeft: 6 }}>🕓 待核对</span> : null}
                </div>
                <input className="inp" style={{ marginBottom: 6 }} value={b.name || ''}
                  placeholder="如 VIP / MG / 内场" onChange={(e) => updBucket(i, { name: e.target.value })} />
                <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>原价</div>
                <input className="inp price-input" type="number" value={b.price}
                  placeholder="未定价" onChange={(e) => setPrice(i, e.target.value)} />
                {b.source_excerpt && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>来源：{b.source_excerpt}</div>}
              </div>
              <div>
                <div className="row" style={{ gap: 8, marginBottom: 4 }}>
                  <div className="muted" style={{ fontSize: 12 }}>包含分区（{b.sections.length}）</div>
                  {b.sections.length > 0 && <button className="src-link" onClick={() => toggleBucketSel(i)}>全选本档</button>}
                  {selected.size > 0 && <button className="src-link" onClick={() => moveSelectedToBucket(i)}>收入所选 →本档</button>}
                </div>
                <div className="pillrow">
                  {b.sections.map((s) => (
                    <span className={`pill${selected.has(selKey(i, s)) ? ' sel' : ''}${drag.dragging && drag.dragging.fromIdx === i && drag.dragging.section === s ? ' dragging' : ''}`} key={s}
                      onPointerDown={(e) => drag.start(e, { fromIdx: i, section: s })}
                      onClick={() => { if (drag.justDragged()) return; toggleSel(i, s) }}
                      title="拖到某档改档；点一下选中">
                      {s}<button onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); removeSection(i, s) }}>✕</button>
                    </span>
                  ))}
                  <ChipAdder onAdd={(v) => addSection(i, v)} />
                </div>
              </div>
              <button className="btn sm ghost" title="删除整档" onClick={() => removeBucket(i)}>🗑</button>
            </div>
          ))}
          <button className="btn sm" style={{ marginTop: 12 }} onClick={addBucket}>＋ 新增一档价格</button>
        </div>
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        {onCancel && <button className="btn" onClick={onCancel} disabled={saving}>{cancelLabel}</button>}
        <div className="spacer" />
        <button className="btn primary" onClick={onSave} disabled={saving || total === 0}>
          {saving ? <span className="spin" /> : (saveLabel || `确认并保存 ${total} 个区的原价`)}
        </button>
      </div>
    </>
  )
}

// 单个"＋区"输入框：回车或失焦时把代码加进当前档。
function ChipAdder({ onAdd }) {
  const [v, setV] = useState('')
  const commit = () => { if (v.trim()) { onAdd(v); setV('') } }
  return (
    <input className="pill-add" value={v} placeholder="＋区"
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } }}
      onBlur={commit} />
  )
}
