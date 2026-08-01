import { useEffect, useState, useRef } from 'react'
import { parseImageJob, parseTextJob, cancelParseJob, claimParseJob, listParseJobs, confirmListings, listUploads, patchUpload, deleteUpload, ABORTED } from '../api.js'
import ParseProgress from './ParseProgress.jsx'
import { pollUntilSettled } from '../lib/pollParseJob.js'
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
  const jobRef = useRef(null)      // 当前这张的后台任务 id（供取消）
  const [waited, setWaited] = useState(0)   // 当前这张已等秒数，喂进度条
  const cancelRef = useRef(false)  // 用户已点取消 → 队列不再往下走
  // 解析队列：解析在后台跑，所以期间还能继续拖新图进来，worker 会顺手处理掉
  const queueRef = useRef([])
  const doneRef = useRef(0)
  const runningRef = useRef(false)
  // 正在解析中的 upload id：这些不能被当成「解析未完成」的孤儿标记出来
  const [parsingUploadIds, setParsingUploadIds] = useState(() => new Set())

  const ctx = [
    `艺人：${event.artist}`,
    event.city && `城市：${event.city}`,
    event.venue && `场馆：${event.venue}`,
    event.show_dates && `演出日期：${event.show_dates}`,
  ].filter(Boolean).join('；')
  const loadUploads = () => listUploads(event.id).then(setUploads).catch(() => setUploads([]))
  useEffect(() => { loadUploads(); recoverJobs() }, [event.id])

  // ⚠️ 修复「切场/刷新后图片入库但显示未命名来源」：
  // 报价入库是**前端拿到解析结果后**才调 confirmListings 的。而图片在提交那一刻就已落盘。
  // 于是只要前端在解析期间断掉（切演唱会=本组件被 key 卸载、刷新、关标签），
  // 服务端任务照样跑完，却没人来取结果 → 库里留下一条 0 报价、无卖家名的孤儿上传。
  // 这里在挂载时把该场次「已完成但没人入库」的任务捡回来补上。
  async function recoverJobs() {
    let jobs = []
    try { jobs = await listParseJobs(event.id) } catch { return }
    const mine = jobs.filter((j) => j.kind === 'table')
    let recovered = 0, heldBack = 0

    // ① 结果还在（server 没重启、1 小时内）→ 补入库，用户不丢东西
    for (const j of mine.filter((x) => x.status === 'done' && x.result?.rows)) {
      const r = j.result
      if (blockersOf(r).length) { heldBack++; continue }   // 可疑的仍要人工定夺，别自动入库
      if (!(await claimOk(j.id))) continue                 // 已经有人入过库了
      try { await importParsed(r); recovered++ } catch { /* 单条失败不挡其余 */ }
    }

    // ② 还在跑的任务 → **接上进度并接手入库**。
    // ⚠️ 不接的话：切到别的演唱会再回来，这一张既没有进度条、又因为 0 报价被标成
    // 「解析未完成」，用户会以为解析被中断了（实测被这么误判过）。
    const running = mine.filter((j) => j.status === 'pending')
    setParsingUploadIds(new Set(running.map((j) => j.meta?.upload_id).filter(Boolean)))
    if (running.length) resumeRunning(running)

    // ③ 结果没了（server 重启 / 超过保留期）→ 那张图**不该留在库里**当一个 0 报价的来源。
    // 排除**任何任务引用到的** upload：pending 的还在跑，done 的可能正被另一个实例入库中，
    // 删了就是把用户刚解析好的东西抹掉。
    const jobUploadIds = new Set(mine.map((j) => j.meta?.upload_id).filter(Boolean))
    let ups = []
    try { ups = await listUploads(event.id) } catch { ups = [] }
    const dead = ups.filter((u) => !u.seller_label && Number(u.listing_count || 0) === 0 && !jobUploadIds.has(u.id))
    for (const u of dead) { try { await deleteUpload(u.id) } catch { /* 已经不在就算了 */ } }

    if (recovered || heldBack || dead.length) {
      await loadUploads()
      const bits = []
      if (recovered) bits.push(`已自动补入之前中断的解析结果：${recovered} 张`)
      if (heldBack) bits.push(`${heldBack} 张有疑问未自动入库，请重传核对`)
      if (dead.length) bits.push(`⚠️ 有 ${dead.length} 张图上传后解析没走完（多半是 server 重启了），已清理，请重新上传这几张`)
      setNotice(bits.join('；') + '。')
    }
  }

  // 接手还在跑的任务：显示进度，跑完补入库（claim 保证不会和别处重复入库）
  async function resumeRunning(running) {
    setBusy(true)
    setProgress({ done: 0, total: running.length })
    let n = 0, ok = 0, inserted = 0
    for (const j of running) {
      setWaited(0)
      jobRef.current = j.id
      const out = await pollUntilSettled(j.id, { onTick: setWaited, shouldStop: () => cancelRef.current })
      if (out.status === 'done' && out.result?.rows && !blockersOf(out.result).length && await claimOk(j.id)) {
        try { const p = await importParsed(out.result); inserted += p.inserted; ok++ } catch { /* 不挡其余 */ }
      }
      setProgress({ done: ++n, total: running.length })
    }
    jobRef.current = null
    setParsingUploadIds(new Set())
    setBusy(false); setProgress(null)
    await loadUploads()
    if (ok) setNotice(`✓ 之前在后台跑的解析已完成并入库：${ok} 张表 / 共 ${inserted} 条。`)
  }


  // 说明：本组件在 App 里按 event.id key，切场=卸载旧实例、挂载新实例 → 解析中(busy)的状态
  // 天然不会串场。**故意不在卸载时 abort**：切场时那张要在后台继续解析、照常入库到原来那场，
  // 别把用户传的图默默丢了（abort 会让它既不出结果也不报错）。已入库的不受影响。

  // 把一次解析结果入库，返回 { inserted, seeded }（日期 hint 逐张生效）；不设 notice / 不 loadUploads，交调用方。
  // seeded = 后端从这批报价截图自动建立的「待核对」原价档数（去概览页确认）。
  // ⚠️ 入库前必须先领取任务（一次性）。结果有两条路能拿到：当次轮询、以及切场/刷新后
  // 「捡回未入库任务」。两条都跑就会把同一张表的报价**重复入库**（listings 只增不改，很难收拾）。
  // 领不到就说明已经有人入过库了，直接跳过。
  // ⚠️ 只有服务端**明确**回 ok:false（=已经有人入过库了）才跳过。
  // 请求本身失败（网络抖动、服务端版本旧还没这个路由…）一律**放行**：
  // 少见的重复入库是看得见、可删的；而误跳过是**静默丢掉用户刚解析好的整张表**，糟得多。
  // （实测踩过：后端没重启、claim 路由 404，于是每张表都被判成"已入库"，全变成 0 报价的孤儿。）
  async function claimOk(jobId) {
    if (!jobId) return true            // 没有任务号（老路径/测试）时不拦
    try { return (await claimParseJob(jobId)).ok !== false } catch { return true }
  }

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

  // 一次多张：**可追加的队列** —— 解析期间还能继续拖新图进来（解析在后台，凭什么不让加）。
  // 队列顺序处理（并发调模型只会互相拖慢、还容易撞上游限流）；单张失败不中断、计入 fail。
  // 有可疑警告的不自动入库，攒进 held 让用户逐张定夺。
  async function handleImages(fileList) {
    const files = [...(fileList || [])]
    if (!files.length) return
    queueRef.current.push(...files)
    setProgress({ done: doneRef.current, total: queueRef.current.length })
    if (runningRef.current) return          // 已有 worker 在跑 → 它会顺手把新加的处理掉
    runWorker()
  }

  async function runWorker() {
    runningRef.current = true
    setErr(null); setNotice(null); setHeld([]); setBusy(true)
    cancelRef.current = false
    doneRef.current = 0
    const tally = { ok: 0, inserted: 0, seeded: 0, randomTiers: 0, partials: 0 }
    const fails = [], holds = []
    let cancelled = false

    while (doneRef.current < queueRef.current.length) {
      if (cancelRef.current) { cancelled = true; break }
      const f = queueRef.current[doneRef.current]
      try {
        setWaited(0)
        let myJob = null
        const r = await parseImageJob(f, event.id, ctx, {
          onJob: (id) => { jobRef.current = id; myJob = id },   // 供取消按钮中断这一张
          onTick: setWaited,
          shouldStop: () => cancelRef.current,
        })
        const blockers = blockersOf(r)
        if (blockers.length) holds.push({ name: f.name, parsed: r, warnings: blockers, job_id: myJob })
        else if (await claimOk(myJob)) {
          const p = await importParsed(r)
          tally.inserted += p.inserted; tally.seeded += p.seeded; tally.randomTiers += p.randomTiers
          tally.ok++; if (isPartial(r)) tally.partials++
        }
      } catch (e) {
        if (e?.code === ABORTED) { cancelled = true; break }   // 取消不算失败
        fails.push({ name: f.name, message: e.message })       // 保留失败原因，别静默吞掉
      }
      doneRef.current += 1
      setProgress({ done: doneRef.current, total: queueRef.current.length })
    }

    const remaining = queueRef.current.length - doneRef.current
    queueRef.current = []; doneRef.current = 0
    jobRef.current = null; runningRef.current = false
    setProgress(null); setBusy(false); setHeld(holds)
    await loadUploads()
    // 已经解析入库的照常保留，只是不再往下做
    const bits = [`${cancelled ? '已取消。' : ''}✓ 解析入库 ${tally.ok} 张表 / 共 ${tally.inserted} 条（报价日期 ${quoteDate}）`]
    if (cancelled && remaining > 0) bits.push(`剩余 ${remaining} 张未处理`)
    if (holds.length) bits.push(`${holds.length} 张有疑问，已暂缓入库（见下方）`)
    if (tally.partials) bits.push(`⚠️ 其中 ${tally.partials} 张内容太长被截断、可能没读全，建议重传这几张核对`)
    if (fails.length) bits.push(`${fails.length} 张失败：${fails.map((f) => `${f.name}（${f.message}）`).join('；')}`)
    if (tally.seeded) bits.push(`已自动建立 ${tally.seeded} 个区的原价（待核对，去「概览」确认）`)
    if (tally.randomTiers) bits.push(`识别到 ${tally.randomTiers} 条“票面档随机”报价，将按票面价匹配该档所有候选区`)
    setNotice(bits.join('；') + '。有误的话点下方缩略图纠错。')
  }

  // 取消：中断正在传的那一张，并让循环不再往下走
  function cancelParsing() {
    cancelRef.current = true
    // 模型请求停不掉，但后端会丢弃结果并清掉已落盘的图，不留 0 报价的空记录
    if (jobRef.current) cancelParseJob(jobRef.current).catch(() => {})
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
      setWaited(0)
      let myJob = null
      const r = await parseTextJob(text, event.id, ctx, {
        onJob: (id) => { jobRef.current = id; myJob = id },
        onTick: setWaited,
        shouldStop: () => cancelRef.current,
      })
      await claimOk(myJob)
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
    } finally { jobRef.current = null; setBusy(false) }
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
  // 0 条报价且没有卖家名 = 解析没走完就断了的**孤儿上传**（切场/刷新会造成）。
  // 单独归一组明说清楚，别让它伪装成一个正常来源混在里面骗人。
  const ORPHAN = '⚠️ 解析未完成（无报价）'
  const PARSING = '⏳ 正在解析中'
  const isOrphan = (u) => !u.seller_label && Number(u.listing_count || 0) === 0 && !parsingUploadIds.has(u.id)
  const groups = {}
  for (const u of uploads) {
    const key = parsingUploadIds.has(u.id) ? PARSING : isOrphan(u) ? ORPHAN : (u.seller_label || '未命名来源')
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
                  <div onClick={(e) => e.stopPropagation()}>
                    <ParseProgress
                      kind="table"
                      waited={waited}
                      label={progress ? `正在解析第 ${progress.done + 1}/${progress.total} 张…` : '正在解析…'}
                      hint="解析在后台进行，已入库的不会丢。表越长越慢（百来行的表约 3 分钟）。"
                      onCancel={cancelParsing}
                    />
                  </div>
                  {/* 解析在后台跑，没理由不让继续加图——点这里/拖进来都会排到队尾 */}
                  <div className="muted" style={{ marginTop: 8, fontSize: 12 }}>
                    ＋ 可以继续拖图进来或点这里选图，会自动排队接着解析
                  </div>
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
            {busy && (
              <ParseProgress kind="table" waited={waited} label="正在解析文本…" onCancel={cancelParsing} />
            )}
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
              {seller === PARSING && (
                <div className="muted" style={{ marginBottom: 8, fontSize: 12 }}>
                  这几张还在后台解析（切走再回来也不会中断），跑完会自动入库并归到对应来源。
                </div>
              )}
              {seller === ORPHAN && (
                <div className="muted" style={{ marginBottom: 8, fontSize: 12 }}>
                  这些图已上传但没读出任何报价——多半是解析途中切换了演唱会或刷新了页面。
                  <b>重新传一次即可</b>；不要的话点缩略图进去删掉。
                </div>
              )}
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
