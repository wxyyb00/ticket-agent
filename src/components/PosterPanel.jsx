// 官方海报 → 各区原价：上传、后台解析、按价格档确认。**内联在【概览】页**，不是弹窗。
//
// ⚠️ 为什么不能做成弹窗（踩过）：解析是后台任务、动辄 5~10 分钟，弹窗一关进度就没了，
// 也没法一边看已有座位图一边处理。内联进页面后，进度和结果都留在原地，
// 用户随时可以走开、回来接着看。
import { useState, useRef, useEffect } from 'react'
import { parsePoster, confirmTiers, deleteUpload, cancelParseJob, claimParseJob, listParseJobs } from '../api.js'
import { useParseJob } from '../lib/useParseJob.js'
import ParseProgress from './ParseProgress.jsx'
import TierEditor, { bucketsToTiers, countSections } from './TierEditor.jsx'

// 这几类问题要拦下来问用户（与后端 POSTER_BLOCKING 一致）
const POSTER_BLOCKING = new Set(['not_poster', 'is_ticket_table', 'artist_mismatch'])

// 把解析出的 tiers（每区一条）分桶。分桶键优先 **颜色**（同价不同色=不同票种，天然分开，
// 校正=把误判的区从一个色桶挪到另一个），其次票种名，再次价格。每桶带票种名 name 供编辑。
export function groupToBuckets(tiers, legend = []) {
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

export default function PosterPanel({ event, hasKey, onSaved }) {
  const eventId = event?.id
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [posterUploadId, setPosterUploadId] = useState(null)
  const [posterUrls, setPosterUrls] = useState([])   // 本轮解析用的海报缩略图
  const [buckets, setBuckets] = useState(null)       // 待确认的价格档
  const [zoomUrl, setZoomUrl] = useState(null)
  const [filledNote, setFilledNote] = useState(null)
  const [heldPoster, setHeldPoster] = useState(null)
  const [posterInfo, setPosterInfo] = useState(null)
  const [parsingJob, setParsingJob] = useState(null)
  const fileRef = useRef()

  const totalSections = countSections(buckets)

  async function doParsePoster(fileList) {
    const files = Array.from(fileList || [])
    if (!files.length) return
    setErr(null); setBusy(true)
    try {
      const started = await parsePoster(files, eventId, `${event.artist || ''} ${event.city || ''} ${event.venue || ''}`)
      setPosterUploadId(started.poster_upload_id)
      setPosterUrls((started.poster_uploads || []).map((u) => u.file_url).filter(Boolean))
      setParsingJob(started.job_id)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // ⚠️ 切页面（离开【概览】→ 本组件卸载）后回来，要能接上还在跑/已跑完的解析。
  // 不接的话：服务端任务照跑，但前端把 job_id 忘了 → 用户看到的是「什么都没发生」。
  // 报价表那边靠 UploadPage.recoverJobs()，海报靠这里。
  useEffect(() => {
    let alive = true
    ;(async () => {
      let jobs = []
      try { jobs = await listParseJobs(eventId) } catch { return }
      if (!alive) return
      const mine = jobs.filter((j) => j.kind === 'poster')
      const running = mine.find((j) => j.status === 'pending')
      if (running) {
        setPosterUrls((running.meta?.poster_uploads || []).map((u) => u.file_url).filter(Boolean))
        setPosterUploadId(running.meta?.poster_uploads?.[0]?.id ?? null)
        setParsingJob(running.id)
        return
      }
      // 已解析完但还没被确认过的 → 直接摆出确认界面。
      // claim 是一次性的：确认过/放弃过的不会每次回概览页又弹一遍。
      const done = mine.find((j) => j.status === 'done' && j.result)
      if (!done) return
      try { if (!(await claimParseJob(done.id)).ok) return } catch { return }
      if (!alive) return
      setPosterUrls((done.result.poster_uploads || []).map((u) => u.file_url).filter(Boolean))
      setPosterUploadId(done.result.poster_upload_id ?? null)
      onPosterParsed(done.result)
    })()
    return () => { alive = false }
  }, [eventId])

  // 取消解析：模型请求停不掉，但后端会作废结果并清掉这批已落盘的海报图
  // （见 runPosterJob 的 isCancelled 自查——必须在补全场次信息之前判）。
  async function cancelParsing() {
    const id = parsingJob
    if (!id) return
    setParsingJob(null); setPosterUrls([]); setPosterUploadId(null)
    try { await cancelParseJob(id) } catch { /* 已经结束了就算了 */ }
    await onSaved?.()
  }

  const { waited } = useParseJob(parsingJob, {
    onDone: (result) => { setParsingJob(null); claimParseJob(parsingJob).catch(() => {}); onPosterParsed(result) },
    onFailed: (error) => { setParsingJob(null); setErr(error) },
  })

  function onPosterParsed(r) {
    const blockers = (r.warnings || []).filter((w) => POSTER_BLOCKING.has(w.code))
    if (blockers.length) { setHeldPoster({ parsed: r, warnings: blockers }); return }
    acceptPoster(r)
  }

  function acceptPoster(r) {
    const bs = groupToBuckets(r.tiers || [], r.legend || [])
    setBuckets(bs.length ? bs : [{ color: '', price: '', sections: [], source_excerpt: '' }])
    setPosterInfo(r.event_info || null)
    setHeldPoster(null)
    const LB = { tour_name: '巡演名', city: '城市', venue: '场馆', show_dates: '日期', face_currency: '币种', face_fx_to_cny: '汇率' }
    const keys = Object.keys(r.filled || {})
    setFilledNote(keys.length ? `已从海报补全：${keys.map((k) => `${LB[k] || k}=${r.filled[k]}`).join('、')}` : null)
  }

  // 丢弃这批海报：把已落盘的图和 upload 行删掉，回到上传前的状态
  async function discardPoster() {
    setBusy(true)
    try {
      for (const u of heldPoster?.parsed?.poster_uploads || []) {
        try { await deleteUpload(u.id) } catch { /* 删不掉就算了，不挡用户 */ }
      }
      setHeldPoster(null); setPosterUploadId(null); setPosterUrls([])
      await onSaved?.()
    } finally { setBusy(false) }
  }

  // 放弃本轮确认（图留着，档位不写库）
  function cancelConfirm() {
    setBuckets(null); setFilledNote(null); setPosterInfo(null)
  }

  async function doConfirmTiers() {
    setBusy(true); setErr(null)
    try {
      await confirmTiers({
        event_id: eventId, poster_upload_id: posterUploadId, tiers: bucketsToTiers(buckets),
        event_info: posterInfo,   // 用户确认无误 → 此时才补全基本信息
      })
      cancelConfirm()
      setPosterUrls([])
      await onSaved?.()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  return (
    <div className="poster-panel">
      {err && <div className="notice err">{err}</div>}
      <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { doParsePoster(e.target.files); e.target.value = '' }} />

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
          <div className="row">
            <button className="btn sm primary" disabled={busy} onClick={() => acceptPoster(heldPoster.parsed)}>确认无误，继续</button>
            <button className="btn sm" disabled={busy} onClick={discardPoster}>丢弃这些图，重传</button>
          </div>
        </div>
      )}

      {/* 解析期间就把这批图摆出来：用户（尤其切页面回来时）要能确认「在解析的是这几张」 */}
      {parsingJob && posterUrls.length > 0 && (
        <div className="thumb-row" style={{ marginBottom: 8 }}>
          {posterUrls.map((u, i) => (
            <img key={i} className="poster-thumb" style={{ width: 100 }} src={u} alt={`解析中${i + 1}`} onClick={() => setZoomUrl(u)} />
          ))}
        </div>
      )}
      {parsingJob && (
        <ParseProgress
          kind="poster"
          waited={waited}
          label="正在后台解析海报…"
          hint="解析在后台进行，可以先去别的页面传报价表，回来接着看。"
          onCancel={cancelParsing}
        />
      )}

      {/* 上传入口：没在解析、也没在确认时才给 */}
      {!parsingJob && !buckets && (
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn primary" disabled={busy || !hasKey} onClick={() => fileRef.current.click()}>
            {busy ? <><span className="spin" /> 上传中…</> : heldPoster ? '📷 重新选图' : '📷 上传海报解析原价（可多张）'}
          </button>
          <span className="muted">
            座位图和价格表若<b>分在几张图</b>，一次多选一起传，会合并分析。
            {!hasKey && ' （未配置 API Key，海报解析不可用）'}
          </span>
        </div>
      )}

      {/* 按价格分组确认 */}
      {buckets && (
        <>
          {filledNote && <div className="notice info">📋 {filledNote}</div>}
          <TierEditor
            buckets={buckets}
            setBuckets={setBuckets}
            posterUrls={posterUrls}
            onZoom={setZoomUrl}
            saving={busy}
            onSave={doConfirmTiers}
            onCancel={cancelConfirm}
            cancelLabel="放弃本次确认"
          />
        </>
      )}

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
