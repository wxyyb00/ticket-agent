import { useState, useRef } from 'react'
import { createEvent, parsePoster, confirmTiers, deleteUpload } from '../api.js'
// 直接用后端那份纯函数（零依赖），避免前后端两套拆分规则漂移
import { splitSections } from '../../server/lib/normalize.mjs'
import { FX_DEFAULT, CURRENCIES } from '../../server/lib/eventinfo.mjs'
import { usePointerDrag } from '../lib/usePointerDrag.js'

// 这几类问题要拦下来问用户（与后端 POSTER_BLOCKING 一致）
const POSTER_BLOCKING = new Set(['not_poster', 'is_ticket_table', 'artist_mismatch'])

// 把解析出的 tiers（每区一条）分桶。分桶键优先 **颜色**（同价不同色=不同票种，天然分开，
// 校正=把误判的区从一个色桶挪到另一个），其次票种名，再次价格。每桶带票种名 name 供编辑。
function groupToBuckets(tiers, legend = []) {
  const useColor = tiers.some((t) => t.color)
  const legendPrice = new Map((legend || []).filter((l) => l.color != null).map((l) => [l.color, l.face_price]))
  const map = new Map()
  for (const t of tiers) {
    const key = useColor ? (t.color ?? '') : (t.tier_name || (t.face_price ?? ''))
    if (!map.has(key)) {
      const price = useColor && legendPrice.has(t.color) ? legendPrice.get(t.color) : (t.face_price ?? '')
      map.set(key, { name: t.tier_name || '', color: useColor ? (t.color ?? '') : '', price: price ?? '', sections: [], source_excerpt: t.source_excerpt || '' })
    }
    const b = map.get(key)
    if (!b.name && t.tier_name) b.name = t.tier_name
    if (t.section && !b.sections.includes(t.section)) b.sections.push(t.section)
    if (!b.source_excerpt && t.source_excerpt) b.source_excerpt = t.source_excerpt
  }
  return [...map.values()].sort((a, b) => (a.price === '' ? 1 : b.price === '' ? -1 : Number(b.price) - Number(a.price)))
}

// 摊平回后端要的 tiers（每区一条）。丢弃没有区的空桶。tier_name=该桶票种名。
function bucketsToTiers(buckets) {
  const out = []
  for (const b of buckets) {
    for (const s of b.sections) {
      out.push({ section: s, face_price: b.price === '' ? null : Number(b.price), tier_name: b.name || null, source_excerpt: b.source_excerpt || null })
    }
  }
  return out
}

// 把某个区从 fromIdx 档移到 toIdx 档（拖拽改档用）。纯函数，可单测。
// 单区精确移动：一区多价时按 fromIdx 定位，不会误动另一档里的同名区；目标档已有则不重复。
export function moveSection(buckets, fromIdx, section, toIdx) {
  if (fromIdx === toIdx || !buckets[fromIdx] || !buckets[toIdx]) return buckets
  const next = buckets.map((b, i) => (i === fromIdx ? { ...b, sections: b.sections.filter((s) => s !== section) } : b))
  if (!next[toIdx].sections.includes(section)) next[toIdx] = { ...next[toIdx], sections: [...next[toIdx].sections, section] }
  return next
}

// 把某个区**复制**到 toIdx 档（源档保留）。用于一区多价：某区合法属于两档、模型只识别出一档。
// 按住 Alt 拖 = 复制（见 onBucketAreaUp）。纯函数，可单测。
export function copySection(buckets, section, toIdx) {
  if (!buckets[toIdx] || buckets[toIdx].sections.includes(section)) return buckets
  return buckets.map((b, i) => (i === toIdx ? { ...b, sections: [...b.sections, section] } : b))
}

// 新建演唱会 +（可选）上传官方海报解析原价表（按价格分组确认）。
export default function EventModal({ hasKey, posterEvent = null, onClose, onCreated }) {
  const [form, setForm] = useState(() => posterEvent ? { artist: posterEvent.artist || '', tour_name: posterEvent.tour_name || '', city: posterEvent.city || '', venue: posterEvent.venue || '', show_dates: posterEvent.show_dates || '', face_currency: posterEvent.face_currency || '', face_fx_to_cny: posterEvent.face_fx_to_cny || '' } : { artist: '', tour_name: '', city: '', venue: '', show_dates: '', face_currency: '', face_fx_to_cny: '' })
  const [eventId, setEventId] = useState(() => posterEvent?.id ?? null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [posterUploadId, setPosterUploadId] = useState(null)
  const [posterUrls, setPosterUrls] = useState([])   // 多张海报缩略图
  const [buckets, setBuckets] = useState(null)   // 待确认的价格档
  const [zoomUrl, setZoomUrl] = useState(null)   // 放大查看的某张海报
  const [selected, setSelected] = useState(() => new Set())  // 批量选中的分区代码
  const [moveTo, setMoveTo] = useState('')       // 批量移动到的目标价
  const [filledNote, setFilledNote] = useState(null)  // 从海报补全的基本信息提示
  const [heldPoster, setHeldPoster] = useState(null)  // 有疑问、暂缓进确认页的海报解析结果
  const [posterInfo, setPosterInfo] = useState(null)  // 海报读到的基本信息，确认时回传补全
  const fileRef = useRef()


  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })
  const totalSections = buckets ? buckets.reduce((n, b) => n + b.sections.length, 0) : 0

  async function doCreate() {
    if (!form.artist.trim()) { setErr('艺人/团体必填'); return }
    if (!form.face_currency) { setErr('\u7968\u9762\u5e01\u79cd\u5fc5\u9009'); return }
    if (!Number.isFinite(Number(form.face_fx_to_cny)) || Number(form.face_fx_to_cny) <= 0) {
      setErr('\u7968\u9762\u6c47\u7387\u5fc5\u987b\u5927\u4e8e 0'); return
    }
    setErr(null); setBusy(true)
    try { const ev = await createEvent(form); setEventId(ev.id) }
    catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  async function doParsePoster(fileList) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    setErr(null); setBusy(true)
    try {
      const r = await parsePoster(files, eventId, `${form.artist} ${form.city} ${form.venue}`)
      setPosterUploadId(r.poster_upload_id)
      setPosterUrls((r.poster_uploads || []).map((u) => u.file_url).filter(Boolean))
      // 传错图/传错团 → 先别进确认页，摆出警告让用户定夺
      const blockers = (r.warnings || []).filter((w) => POSTER_BLOCKING.has(w.code))
      if (blockers.length) { setHeldPoster({ parsed: r, warnings: blockers }); return }
      acceptPoster(r)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // 进确认页（解析没问题、或用户看过警告后坚持继续）
  function acceptPoster(r) {
    const bs = groupToBuckets(r.tiers || [], r.legend || [])
    setBuckets(bs.length ? bs : [{ color: '', price: '', sections: [], source_excerpt: '' }])
    setSelected(new Set())
    setPosterInfo(r.event_info || null)   // 确认时才回传给后端补全基本信息
    setHeldPoster(null)
    const LB = { tour_name: '巡演名', city: '城市', venue: '场馆', show_dates: '日期', face_currency: '币种', face_fx_to_cny: '汇率' }
    const keys = Object.keys(r.filled || {})
    setFilledNote(keys.length ? `已从海报补全：${keys.map((k) => `${LB[k] || k}=${r.filled[k]}`).join('、')}（如有误可重建时修改）` : null)
  }

  // 丢弃这批海报：把已落盘的图和 upload 行删掉，回到上传前的状态
  async function discardPoster() {
    setBusy(true)
    try {
      for (const u of heldPoster?.parsed?.poster_uploads || []) {
        try { await deleteUpload(u.id) } catch { /* 删不掉就算了，不挡用户 */ }
      }
      setHeldPoster(null); setPosterUploadId(null); setPosterUrls([])
    } finally { setBusy(false) }
  }

  // 选中态的身份必须是「第几桶的哪个区」而非裸区代码：同一个区可以合法地出现在多个价格档
  // （一区多价位，如 TXT 的 F17 同时在 198000 和 154000）。用裸代码会让两档的 F17 串台。
  const selKey = (i, s) => `${i}:${s}`

  const updBucket = (i, patch) => setBuckets(buckets.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  const setPrice = (i, v) => updBucket(i, { price: v })
  const removeSection = (i, s) => { updBucket(i, { sections: buckets[i].sections.filter((x) => x !== s) }); setSelected((p) => { const n = new Set(p); n.delete(selKey(i, s)); return n }) }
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

  // 选中 + 移动：选一个区也行（逐区校正），选一片也行（外圈几十个区一次归位）。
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
  const clearSel = () => setSelected(new Set())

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

  // 删掉选中的区（传错/多识别出来的区）
  function removeSelected() {
    if (selected.size === 0) return
    setBuckets(buckets.map((b, i) => ({ ...b, sections: b.sections.filter((s) => !selected.has(selKey(i, s))) })))
    clearSel()
  }

  // ── 拖拽改档：把区 chip 直接拖进目标价格档（复用共享 usePointerDrag）──────
  // tap-vs-drag 阈值在 hook 里；这里只定义「落到某档」做什么：Alt=复制、否则移动。
  function onBucketDrop(data, overIdx, e) {
    if (overIdx === data.fromIdx) return
    if (e?.altKey) { setBuckets((bs) => copySection(bs, data.section, overIdx)); return }
    setBuckets((bs) => moveSection(bs, data.fromIdx, data.section, overIdx))
    setSelected((p) => { const n = new Set(p); n.delete(selKey(data.fromIdx, data.section)); return n })
  }
  const drag = usePointerDrag({ onDrop: onBucketDrop })

  async function doConfirmTiers() {
    setBusy(true); setErr(null)
    try {
      await confirmTiers({
        event_id: eventId, poster_upload_id: posterUploadId, tiers: bucketsToTiers(buckets),
        event_info: posterInfo,   // 用户确认无误 → 此时才补全基本信息
      })
      await onCreated(eventId); onClose()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  async function finishNoPoster() { await onCreated(eventId); onClose() }

  // 故意不给 overlay 加 onClick：点窗口外自动关闭会误触，填一半的表单就没了
  return (
    <div className="overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()} style={buckets ? { maxWidth: 980 } : undefined}>
        <div className="modal-head">
          <strong>{posterEvent ? '给已有演唱会补传海报' : '新建演唱会'}</strong>
          <div className="spacer" />
          <button className="btn sm" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          {err && <div className="notice err">{err}</div>}

          {/* 第一步：基本信息 */}
          {!eventId && (
            <>
              <div className="row" style={{ gap: 12 }}>
                <label className="field grow" style={{ minWidth: 180 }}>艺人 / 团体 *
                  <input className="inp" value={form.artist} onChange={set('artist')} placeholder="如 POND PHUWIN" />
                </label>
                <label className="field grow" style={{ minWidth: 180 }}>巡演名
                  <input className="inp" value={form.tour_name} onChange={set('tour_name')} placeholder="如 SPACE SOUL-ODYSSEY" />
                </label>
              </div>
              <div className="row" style={{ gap: 12, marginTop: 12 }}>
                <label className="field grow">城市<input className="inp" value={form.city} onChange={set('city')} placeholder="曼谷" /></label>
                <label className="field grow">场馆<input className="inp" value={form.venue} onChange={set('venue')} placeholder="IMPACT ARENA" /></label>
                <label className="field grow">多场日期(逗号分隔)<input className="inp" value={form.show_dates} onChange={set('show_dates')} placeholder="8.21,8.22,8.23" /></label>
              </div>
              <div className="row" style={{ gap: 12, marginTop: 12, alignItems: 'flex-end' }}>
                <label className="field" style={{ maxWidth: 150 }}>票面币种
                  <select className="inp" required aria-required="true" value={form.face_currency}
                    onChange={(e) => { const c = e.target.value; setForm({ ...form, face_currency: c, face_fx_to_cny: FX_DEFAULT[c] ?? form.face_fx_to_cny }) }}>
                    <option value="" disabled>{'\u8bf7\u9009\u62e9\u5e01\u79cd\uff08\u5fc5\u9009\uff09'}</option>
                    {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
                  </select>
                </label>
                <label className="field" style={{ maxWidth: 200 }}>票面→人民币汇率
                  <input className="inp" type="number" step="0.0001" value={form.face_fx_to_cny}
                    onChange={(e) => setForm({ ...form, face_fx_to_cny: e.target.value })} />
                </label>
                <span className="muted">黄牛售价本身是人民币；票面是当地价，用汇率折算才能算加价倍数。</span>
              </div>
              <div className="row" style={{ marginTop: 18 }}>
                <button className="btn primary" onClick={doCreate} disabled={busy}>
                  {busy ? <span className="spin" /> : '下一步：上传官方海报（可选）'}
                </button>
              </div>
            </>
          )}

          {/* 第二步：海报解析原价（可选） */}
          {eventId && buckets === null && (
            <>
              <div className="notice info">
                演唱会已创建 ✓ 现在可上传<b>官方购票海报/票档图</b>，自动读出各区原价（用于算加价倍数）。
                座位图和价格表若<b>分在几张图</b>，可一次多选一起传，系统会合并分析。
                {!hasKey && <>（当前未配置 API Key，海报解析不可用，可跳过。）</>}
              </div>
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => doParsePoster(e.target.files)} />

              {/* 兜底：传错图/传错团时不进确认页，也不会去动这场的基本信息 */}
              {heldPoster && (
                <div className="notice warn">
                  <div><b>⚠️ 这批图看着不对</b>：</div>
                  <ul style={{ margin: '6px 0 8px', paddingLeft: 20 }}>
                    {heldPoster.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
                  </ul>
                  <div className="muted" style={{ marginBottom: 8 }}>
                    读出 {heldPoster.parsed.tiers?.length || 0} 个分区。
                    <b>已暂停，没有改动这场的基本信息</b>（场馆/日期等）。
                  </div>
                  {posterUrls.length > 0 && (
                    <div className="thumb-row" style={{ marginBottom: 8 }}>
                      {posterUrls.map((u, i) => (
                        <img key={i} className="poster-thumb" style={{ width: 100 }} src={u} alt={`图${i + 1}`} onClick={() => setZoomUrl(u)} />
                      ))}
                    </div>
                  )}
                  <div className="row">
                    <button className="btn sm primary" disabled={busy} onClick={() => acceptPoster(heldPoster.parsed)}>确认无误，继续</button>
                    <button className="btn sm" disabled={busy} onClick={discardPoster}>丢弃这些图，重传</button>
                  </div>
                </div>
              )}

              <div className="row">
                <button className="btn primary" disabled={busy || !hasKey} onClick={() => fileRef.current.click()}>
                  {busy ? <><span className="spin" /> 解析中…</> : heldPoster ? '📷 重新选图' : '📷 上传海报解析原价（可多张）'}
                </button>
                <button className="btn" onClick={finishNoPoster} disabled={busy}>跳过，直接用</button>
              </div>
            </>
          )}

          {/* 第三步：按价格分组确认 */}
          {buckets && (
            <>
              {filledNote && <div className="notice info">📋 {filledNote}</div>}
              <div className="section-title">确认票价档位（{totalSections} 个区 / {buckets.length} 档）</div>
              <div className="muted" style={{ marginBottom: 12 }}>
                每档可填<b>票种名</b>(VIP/MG/内场…)+原价+分区。<b>同价但不同票种</b>(如 VIP、MG 都 7900)请分成两档;
                <b>一个区有多个价位</b>就把它同时放进多档。<b>点区标签可多选</b>再一次性挪到某档，或<b>直接把区拖进目标档</b>（<b>按住 Alt 拖 = 复制</b>到该档，用于一区多价）。
                模型颜色判断可能不准，<b>点左侧海报放大对照色卡</b>校正。
              </div>
              {selected.size > 0 && (
                <div className="batch-bar">
                  <b>已选 {selected.size} 个区 → 移到：</b>
                  {/* 直接列出所有现有档位，点一下就归位——手机上比输数字快得多，
                      选一个区时就是「逐区校正」，选一片时就是批量归位。 */}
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
                      <img key={i} className="poster-thumb" style={{ marginBottom: 8 }} src={u} alt={`海报${i + 1}`} onClick={() => setZoomUrl(u)} />
                    ))}
                    <div className="muted" style={{ textAlign: 'center', marginTop: 2 }}>🔍 点击放大看色卡{posterUrls.length > 1 ? `（共 ${posterUrls.length} 张）` : ''}</div>
                  </div>
                )}
                <div className="grow" {...drag.zoneProps}>
                  {buckets.map((b, i) => (
                    <div className={`bucket${drag.over === i && drag.dragging && drag.dragging.fromIdx !== i ? ' drop-target' : ''}`} key={i}
                      ref={drag.targetRef(i)}>
                      <div>
                        <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>票种名{b.color ? ` · ${b.color}` : ''}</div>
                        <input className="inp" style={{ marginBottom: 6 }} value={b.name || ''}
                          placeholder="如 VIP / MG / 内场" onChange={(e) => updBucket(i, { name: e.target.value })} />
                        <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>原价</div>
                        <input className="inp price-input" type="number" value={b.price}
                          placeholder="未定价" onChange={(e) => setPrice(i, e.target.value)} />
                        {b.source_excerpt && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>色卡：{b.source_excerpt}</div>}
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
                <button className="btn" onClick={finishNoPoster} disabled={busy}>跳过海报</button>
                <div className="spacer" />
                <button className="btn primary" onClick={doConfirmTiers} disabled={busy || totalSections === 0}>
                  {busy ? <span className="spin" /> : `确认并保存 ${totalSections} 个区的原价`}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {zoomUrl && (
        <div className="zoom-overlay" onClick={() => setZoomUrl(null)}>
          <img src={zoomUrl} alt="海报放大" />
        </div>
      )}
    </div>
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
