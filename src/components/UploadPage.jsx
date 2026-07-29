import { useEffect, useState, useRef } from 'react'
import { parseImage, parseText, confirmListings, listUploads, patchUpload, deleteUpload, ABORTED } from '../api.js'
import SourceThumb from './SourceThumb.jsx'
import UploadEditor from './UploadEditor.jsx'
import { isNearDuplicate } from '../../server/lib/track.mjs'
import { normalizeDate } from '../../server/lib/normalize.mjs'
import { usePointerDrag } from '../lib/usePointerDrag.js'

const today = () => new Date().toISOString().slice(0, 10)
const YEAR = new Date().getFullYear()

// 把模型识别到的图上日期（如 "8.15" / "2026.8.15"）转成 YYYY-MM-DD
function hintToISO(h) {
  if (!h) return null
  const p = (n) => String(n).padStart(2, '0')
  let m = String(h).match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/)
  if (m) return `${m[1]}-${p(m[2])}-${p(m[3])}`
  m = String(h).match(/(\d{1,2})[.\-/](\d{1,2})/)
  if (m) return `${YEAR}-${p(m[1])}-${p(m[2])}`
  return null
}

// 模型有时把**演唱会演出日**误当成报价日回填。若 hint 命中该场的演出日期
// （event.show_dates 或解析行里的 show_date），就别用它、守用户选的上传日期。
// 按「月.日」比较，规避年份/写法差异。纯函数，可单测。
export function hintIsShowDate(hint, showDates, rows = []) {
  const h = normalizeDate(hint)
  if (!h) return false
  const set = new Set()
  for (const d of String(showDates || '').split(/[,，、;；\s]+/)) { const n = normalizeDate(d); if (n) set.add(n) }
  for (const r of rows || []) { const n = normalizeDate(r?.show_date); if (n) set.add(n) }
  return set.has(h)
}

// 上传一批黄牛报价：截图/文本 → 解析 → **自动入库** → 下方按来源归行显示；点缩略图纠错。
export default function UploadPage({ event, hasKey }) {
  const [mode, setMode] = useState('image')
  const [text, setText] = useState('')
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [notice, setNotice] = useState(null)
  const [quoteDate, setQuoteDate] = useState(today())
  const [uploads, setUploads] = useState([])
  const [editing, setEditing] = useState(null)   // upload 对象 | 'new' | null
  const [progress, setProgress] = useState(null)  // {done, total} | null，多图批处理进度
  const [held, setHeld] = useState([])            // 有疑问、暂缓入库的解析结果，等用户定夺
  const [editingSeller, setEditingSeller] = useState(null)
  const [sellerDraft, setSellerDraft] = useState('')
  const [sellerSaving, setSellerSaving] = useState(false)
  const fileRef = useRef()
  const abortRef = useRef(null)    // 当前这张的 AbortController
  const cancelRef = useRef(false)  // 用户已点取消 → 循环不再往下走

  const ctx = [
    `艺人：${event.artist}`,
    event.city && `城市：${event.city}`,
    event.venue && `场馆：${event.venue}`,
    event.show_dates && `演出日期：${event.show_dates}`,
  ].filter(Boolean).join('；')
  const loadUploads = () => listUploads(event.id).then(setUploads).catch(() => setUploads([]))
  useEffect(() => { loadUploads() }, [event.id])
  // 说明：本组件在 App 里按 event.id key，切场=卸载旧实例、挂载新实例 → 解析中(busy)的状态
  // 天然不会串场。**故意不在卸载时 abort**：切场时那张要在后台继续解析、照常入库到原来那场，
  // 别把用户传的图默默丢了（abort 会让它既不出结果也不报错）。已入库的不受影响。

  // 把一次解析结果入库，返回 { inserted, seeded }（日期 hint 逐张生效）；不设 notice / 不 loadUploads，交调用方。
  // seeded = 后端从这批报价截图自动建立的「待核对」原价档数（去概览页确认）。
  async function importParsed(r) {
    // 只在 hint 是真·报价日（不是演出日误判）时才采用它覆盖用户选择
    const hintISO = hintToISO(r.quote_date_hint)
    const useHint = hintISO && !hintIsShowDate(r.quote_date_hint, event.show_dates, r.rows)
    const eff = useHint ? hintISO : quoteDate
    if (useHint) setQuoteDate(eff)
    const rows = r.rows.map((x) => ({ ...x, row: x.row_label }))
    const res = await confirmListings({
      upload_id: r.upload_id, event_id: event.id, rows,
      seller_label: r.suggested_seller || r.seller_label || null, quote_date: eff,
    })
    return {
      inserted: res.inserted || 0,
      seeded: res.seeded_tiers || 0,
      randomTiers: r.rows.filter((x) => x.section_scope === 'face_tier_random').length,
    }
  }

  // 这几类问题（传错团/传错图/传成海报）不该悄悄入库，先拦下来问用户
  const BLOCKING = new Set([
    'not_ticket', 'is_poster', 'artist_mismatch',
    'city_mismatch', 'venue_mismatch', 'show_date_mismatch',
  ])
  const blockersOf = (r) => (r.warnings || []).filter((w) => BLOCKING.has(w.code))
  // partial=大表被截断只救回部分行(非阻塞)：照常入库，但要提示用户这张可能不全、建议重传。
  const isPartial = (r) => (r.warnings || []).some((w) => w.code === 'partial')

  // 一次多张：顺序逐张解析+入库，显示 n/n；单张失败不中断、计入 fail。
  // 有可疑警告的不自动入库，攒进 held 让用户逐张定夺。
  async function handleImages(fileList) {
    const files = [...(fileList || [])]
    if (!files.length) return
    setErr(null); setNotice(null); setHeld([]); setBusy(true)
    setProgress({ done: 0, total: files.length })
    cancelRef.current = false
    let ok = 0, inserted = 0, seeded = 0, randomTiers = 0, partials = 0, cancelledAt = null
    const fails = [], holds = []
    for (let i = 0; i < files.length; i++) {
      if (cancelRef.current) { cancelledAt = i; break }   // 上一张结束后用户点了取消
      try {
        const ctl = new AbortController()
        abortRef.current = ctl                            // 供取消按钮中断这一张
        const r = await parseImage(files[i], event.id, ctx, ctl.signal)
        const blockers = blockersOf(r)
        if (blockers.length) holds.push({ name: files[i].name, parsed: r, warnings: blockers })
        else { const p = await importParsed(r); inserted += p.inserted; seeded += p.seeded; randomTiers += p.randomTiers; ok++; if (isPartial(r)) partials++ }
      } catch (e) {
        if (e?.code === ABORTED) { cancelledAt = i; break }   // 取消不算失败
        fails.push({ name: files[i].name, message: e.message })   // 保留失败原因，别静默吞掉
      }
      setProgress({ done: i + 1, total: files.length })
    }
    abortRef.current = null
    setProgress(null); setBusy(false); setHeld(holds)
    await loadUploads()
    // 已经解析入库的照常保留，只是不再往下做
    const bits = [`${cancelledAt != null ? '已取消。' : ''}✓ 解析入库 ${ok} 张表 / 共 ${inserted} 条（报价日期 ${quoteDate}）`]
    if (cancelledAt != null) bits.push(`剩余 ${files.length - cancelledAt} 张未处理`)
    if (holds.length) bits.push(`${holds.length} 张有疑问，已暂缓入库（见下方）`)
    if (partials) bits.push(`⚠️ 其中 ${partials} 张内容太长被截断、可能没读全，建议重传这几张核对`)
    if (fails.length) bits.push(`${fails.length} 张失败：${fails.map((f) => `${f.name}（${f.message}）`).join('；')}`)
    if (seeded) bits.push(`已自动建立 ${seeded} 个区的原价（待核对，去「概览」确认）`)
    if (randomTiers) bits.push(`识别到 ${randomTiers} 条“票面档随机”报价，将按票面价匹配该档所有候选区`)
    setNotice(bits.join('；') + '。有误的话点下方缩略图纠错。')
  }

  // 取消：中断正在传的那一张，并让循环不再往下走
  function cancelParsing() {
    cancelRef.current = true
    abortRef.current?.abort()
  }

  // ── 拖拽归类：缩略图拖到另一已有来源分组 → patchUpload 改 seller_label（复用共享 usePointerDrag）──
  // 只在已有精确分组间移动；tap-vs-drag 阈值在 hook 里。落库走现成 patchUpload（级联重算指纹）。
  async function onGroupDrop(u, overSeller) {
    const curKey = u.seller_label || '未命名来源'
    if (overSeller === curKey) return
    const targetLabel = overSeller === '未命名来源' ? null : overSeller
    try {
      await patchUpload(u.id, { seller_label: targetLabel, quote_date: u.quote_date })
      await loadUploads()
    } catch (e) { setErr(e.message) }
  }

  function beginSellerEdit(seller) {
    setEditingSeller(seller)
    setSellerDraft(seller === '未命名来源' ? '' : seller)
  }

  async function saveSellerEdit(seller, list) {
    const label = sellerDraft.trim()
    if (!label) { setErr('来源名称不能为空'); return }
    if (label === seller) { setEditingSeller(null); return }
    setSellerSaving(true); setErr(null)
    try {
      await Promise.all(list.map((u) => patchUpload(u.id, { seller_label: label, quote_date: u.quote_date })))
      setEditingSeller(null)
      await loadUploads()
    } catch (e) { setErr(e.message) } finally { setSellerSaving(false) }
  }
  const thumbDrag = usePointerDrag({ onDrop: onGroupDrop })
  // 点缩略图进纠错（拖拽后抑制这次点击）
  const openEditor = (u) => { if (thumbDrag.justDragged()) return; setEditing(u) }

  async function handleText() {
    if (!text.trim()) return
    setErr(null); setNotice(null); setHeld([]); setBusy(true)
    try {
      const ctl = new AbortController()
      abortRef.current = ctl
      const r = await parseText(text, event.id, ctx, ctl.signal)
      const blockers = blockersOf(r)
      if (blockers.length) {
        setHeld([{ name: '粘贴的文本', parsed: r, warnings: blockers }])
      } else {
        const p = await importParsed(r)
        setText('')
        setNotice(`✓ 已入库 ${p.inserted} 条（报价日期 ${quoteDate}）`
          + (p.seeded ? `；已自动建立 ${p.seeded} 个区的原价（待核对，去「概览」确认）` : '')
          + (p.randomTiers ? `；识别到 ${p.randomTiers} 条“票面档随机”报价，将按票面价匹配候选区` : '')
          + (isPartial(r) ? '；⚠️ 内容太长被截断、可能没读全，建议重传核对' : '')
          + '。有误的话点下方缩略图纠错。')
      }
      await loadUploads()
    } catch (e) {
      if (e?.code !== ABORTED) setErr(e.message)   // 取消不当作错误
      else setNotice('已取消解析。')
    } finally { abortRef.current = null; setBusy(false) }
  }

  // 用户看过警告后仍确认入库
  async function acceptHeld(idx) {
    const h = held[idx]
    setBusy(true)
    try {
      const p = await importParsed(h.parsed)
      setHeld(held.filter((_, j) => j !== idx))
      await loadUploads()
      setNotice(`✓ 已按你的确认入库 ${p.inserted} 条（${h.name}）${p.seeded ? `；已自动建立 ${p.seeded} 个区的原价（待核对）` : ''}`
        + `${p.randomTiers ? `；识别到 ${p.randomTiers} 条“票面档随机”报价` : ''}。`)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // 用户明确丢弃可疑解析：连同解析接口已先落盘的原图/空 uploads 行一起删除。
  async function discardHeld(idx) {
    const h = held[idx]
    setBusy(true)
    try {
      if (h?.parsed?.upload_id) await deleteUpload(h.parsed.upload_id)
      setHeld((items) => items.filter((_, j) => j !== idx))
      await loadUploads()
      setNotice('已丢弃「' + h.name + '」及其上传图片。')
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // 按来源标签分组（同一张表多次上传 = 一组一行）；组内按报价日期(退创建日期)升序，时间序更直观。
  const dateKey = (u) => u.quote_date || u.created_at?.slice(0, 10) || ''
  const groups = {}
  for (const u of uploads) {
    const key = u.seller_label || '未命名来源'
    ;(groups[key] ||= []).push(u)
  }
  for (const k of Object.keys(groups)) groups[k].sort((a, b) => String(dateKey(a)).localeCompare(String(dateKey(b))))

  // 表名疑似打歪：两个组名仅差空格/大小写 → 多半是同一张表被写成了两个名字，
  // 追踪页会画成两根线。只提示、不自动合并（表身份=精确字符串，也真有故意同名不同表的）。
  const groupNames = Object.keys(groups)
  const nearDups = []
  for (let i = 0; i < groupNames.length; i++) {
    for (let j = i + 1; j < groupNames.length; j++) {
      if (isNearDuplicate(groupNames[i], groupNames[j])) nearDups.push([groupNames[i], groupNames[j]])
    }
  }

  return (
    <div>
      <div className="card">
        <h2>上传票务报价 · {event.artist}</h2>
        <div className="muted">扔进黄牛的座位截图或粘贴文本，<b>解析后直接入库</b>；表格会列在下方，同一张表按来源归为一行。发现哪行不对，点缩略图进去改。</div>

        <div className="row" style={{ marginTop: 14, alignItems: 'flex-end', gap: 12 }}>
          <div className="tabs" style={{ width: 'fit-content' }}>
            <button className={`tab ${mode === 'image' ? 'active' : ''}`} onClick={() => setMode('image')}>📷 截图</button>
            <button className={`tab ${mode === 'text' ? 'active' : ''}`} onClick={() => setMode('text')}>📝 粘贴文本</button>
          </div>
          <label className="field" style={{ maxWidth: 190 }}>报价日期（这批价是哪天的）
            <input className="inp" type="date" value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />
          </label>
          <span className="muted">若图上写了日期会自动采用。累积的老图记得改成当时的日期。</span>
        </div>

        {mode === 'image' && (
          <>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => handleImages(e.target.files)} />
            <div className={`dropzone ${drag ? 'drag' : ''}`} style={{ marginTop: 14 }}
              onClick={() => hasKey && fileRef.current.click()}
              onDragOver={(e) => { e.preventDefault(); setDrag(true) }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); if (hasKey) handleImages(e.dataTransfer.files) }}>
              {busy ? (
                <>
                  <span className="spin" /> {progress ? `解析中 ${progress.done}/${progress.total}…` : '解析并入库中…'}
                  <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                    单张约需 1 分钟（图片走隧道慢），已入库的不会丢
                  </div>
                  <button className="btn sm" style={{ marginTop: 10 }}
                    onClick={(e) => { e.stopPropagation(); cancelParsing() }}>✕ 取消解析</button>
                </>
              ) : hasKey ? '把截图拖到这里，或点击选择文件（可多张，解析后自动入库）'
                : '未配置 API Key，截图解析不可用。可用「粘贴文本」或「手动录入」。'}
            </div>
          </>
        )}
        {mode === 'text' && (
          <>
            <textarea className="inp" style={{ marginTop: 14 }} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={'把黄牛报价文字粘进来，例如：\n8.21 A2 AH 1X 18000\n8.22 SM B 1X 6000 连坐\n...'} />
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn primary" onClick={handleText} disabled={busy || !text.trim()}>
                {busy ? <span className="spin" /> : hasKey ? '解析并入库' : '解析（需 API Key）'}
              </button>
              <button className="btn" onClick={() => setEditing('new')}>✍️ 手动录入</button>
            </div>
          </>
        )}
        {mode === 'image' && <button className="btn" style={{ marginTop: 10 }} onClick={() => setEditing('new')}>✍️ 手动录入</button>}

        {err && <div className="notice err" style={{ marginTop: 12 }}>{err}</div>}
        {notice && <div className="notice info" style={{ marginTop: 12 }}>{notice}</div>}

        {/* 兜底：可疑的图不自动入库，摆出来让用户决定 */}
        {held.map((h, i) => (
          <div className="notice warn" style={{ marginTop: 12 }} key={i}>
            <div><b>⚠️ {h.name}</b> —— 已暂缓入库：</div>
            <ul style={{ margin: '6px 0 8px', paddingLeft: 20 }}>
              {h.warnings.map((w, j) => <li key={j}>{w.message}</li>)}
            </ul>
            <div className="muted" style={{ marginBottom: 8 }}>
              解析出 {h.parsed.rows?.length || 0} 条。确认没问题的话可以照样入库。
            </div>
            <div className="row">
              <button className="btn sm primary" disabled={busy} onClick={() => acceptHeld(i)}>确认无误，仍然入库</button>
              <button className="btn sm" disabled={busy} onClick={() => discardHeld(i)}>丢弃（删除图片）</button>
            </div>
          </div>
        ))}
      </div>

      {/* 已上传的表格（按来源归行） */}
      <div className="card" {...thumbDrag.zoneProps}>
        <div className="row"><h2>已上传的表格</h2><div className="spacer" /><span className="muted">{uploads.length} 张 · 点缩略图查看/纠错 · 双击来源标题可重命名</span></div>
        {nearDups.length > 0 && (
          <div className="notice warn" style={{ marginTop: 10 }}>
            ⚠️ 有表名长得很像：{nearDups.map(([a, b]) => `「${a}」和「${b}」`).join('、')}。
            若其实是同一张表，追踪页会画成两根线——点下面的缩略图进纠错，把表名改成同一个（下拉里选已有的）。
          </div>
        )}
        {uploads.length === 0 ? (
          <div className="empty"><div className="big">🧾</div>还没有上传。传一张黄牛报价表试试。</div>
        ) : (
          Object.entries(groups).map(([seller, list]) => (
            <div key={seller} data-seller={seller} ref={thumbDrag.targetRef(seller)}
              className={thumbDrag.over === seller && thumbDrag.dragging && (thumbDrag.dragging.seller_label || '未命名来源') !== seller ? 'drop-target-group' : ''}
              style={{ marginTop: 14 }}>
              <div className="section-title" style={{ marginBottom: 8 }}>
                {editingSeller === seller ? (
                  <input className="inp" autoFocus value={sellerDraft} placeholder="来源名称"
                    onChange={(e) => setSellerDraft(e.target.value)}
                    onBlur={(e) => { if (e.currentTarget.dataset.skipBlur !== '1') saveSellerEdit(seller, list) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.dataset.skipBlur = '1'; saveSellerEdit(seller, list) } if (e.key === 'Escape') { e.currentTarget.dataset.skipBlur = '1'; setEditingSeller(null) } }}
                    disabled={sellerSaving} />
                ) : (
                  <span title="双击修改来源名称" onDoubleClick={() => beginSellerEdit(seller)}>{seller}</span>
                )}
                <span className="muted"> · {list.length} 次上传（拖动缩略图可改归属）</span>
              </div>
              <div className="thumb-row">
                {list.map((u) => (
                  <div key={u.id} className={`thumb-cell${thumbDrag.dragging && thumbDrag.dragging.id === u.id ? ' dragging' : ''}`}
                    onPointerDown={(e) => thumbDrag.start(e, u)} onClick={() => openEditor(u)}>
                    <SourceThumb fileUrl={u.file_url} width={140} height={92} onClick={() => openEditor(u)}
                      fallbackText={u.raw_text} title="点击查看/纠错；拖到别的来源改归属" />
                    <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{u.quote_date || u.created_at?.slice(0, 10)} · {u.listing_count} 条</div>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>

      {editing && (
        <UploadEditor
          event={event}
          upload={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => { setEditing(null); await loadUploads() }}
        />
      )}
    </div>
  )
}
