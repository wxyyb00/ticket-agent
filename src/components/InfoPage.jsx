import { useEffect, useState } from 'react'
import { getTiers, getEventPosters, deleteEvent, getFaceCheck, applyFaceFix, reviewTiers, patchTier, deleteTier } from '../api.js'
import SourceViewer from './SourceViewer.jsx'
import EditEventModal from './EditEventModal.jsx'

// 演唱会概览：基本信息 + 票价种类(票种名/颜色/原价/分区) + 座位图海报(可放大) + 删除整场。
export default function InfoPage({ event, onDeleted, onUpdated }) {
  const [editing, setEditing] = useState(false)
  const [tiers, setTiers] = useState([])
  const [posters, setPosters] = useState([])
  const [zoom, setZoom] = useState(null)
  // 删除整场：要手打艺人名才点亮按钮，挡误触（手机上尤其容易）
  const [confirming, setConfirming] = useState(false)
  const [typed, setTyped] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [delErr, setDelErr] = useState(null)
  // 报价截图校对海报原价：建议列表 + 采纳状态 + 溯源弹窗
  const [faceSug, setFaceSug] = useState([])
  const [applying, setApplying] = useState(null)   // 正在采纳的 section
  const [faceMsg, setFaceMsg] = useState(null)
  const [src, setSrc] = useState(null)
  // 待核对原价（报价截图自动 seed 的 provisional 档）：核对/改价/删
  const [tierMsg, setTierMsg] = useState(null)
  const [editTier, setEditTier] = useState(null)   // { id, value } 正在改价的档
  const [busyTier, setBusyTier] = useState(null)   // 正在操作的档 id，或 'all'

  async function doDelete() {
    setDeleting(true); setDelErr(null)
    try {
      const r = await deleteEvent(event.id)
      onDeleted?.(event.id, r)
    } catch (e) { setDelErr(e.message); setDeleting(false) }
  }

  // 采纳一条校对建议 → 写 event_tiers → 重新拉 tiers 和建议
  async function acceptFace(s) {
    setApplying(s.section); setFaceMsg(null)
    try {
      const r = await applyFaceFix(event.id, [{ section: s.section, face_price: s.quote_face }])
      setFaceMsg(`✓ ${s.section} 原价已${r.updated ? '改为' : '补录'} ${s.quote_face} ${cur}`)
      const [t, fc] = await Promise.all([getTiers(event.id), getFaceCheck(event.id)])
      setTiers(t); setFaceSug(fc.suggestions || [])
    } catch (e) { setFaceMsg(`采纳失败：${e.message}`) } finally { setApplying(null) }
  }

  // 待核对原价：全部确认 / 逐个确认 / 改价 / 删除。fn 返回 ok 提示文案（可空），改完重拉 tiers。
  async function runTier(id, fn) {
    setBusyTier(id); setTierMsg(null)
    try { const msg = await fn(); setTiers(await getTiers(event.id)); if (msg) setTierMsg(msg) }
    catch (e) { setTierMsg(`操作失败：${e.message}`) } finally { setBusyTier(null) }
  }
  const confirmAllTiers = () => runTier('all', async () => {
    const r = await reviewTiers(event.id); return `✓ 已确认 ${r.confirmed} 个区的原价`
  })
  const confirmOneTier = (t) => runTier(t.id, () => patchTier(t.id, { provisional: 0 }))
  const removeOneTier = (t) => runTier(t.id, () => deleteTier(t.id))
  const saveTierEdit = () => { const t = editTier; runTier(t.id, async () => { await patchTier(t.id, { face_price: t.value }); setEditTier(null) }) }

  useEffect(() => {
    getTiers(event.id).then(setTiers).catch(() => setTiers([]))
    getEventPosters(event.id).then(setPosters).catch(() => setPosters([]))
    getFaceCheck(event.id).then((r) => setFaceSug(r.suggestions || [])).catch(() => setFaceSug([]))
    setFaceMsg(null); setApplying(null)
    setTierMsg(null); setEditTier(null); setBusyTier(null)
    // 切换场次时收起删除确认，别把「已打好的确认名」带到另一场去。
    // ⚠️ deleting 必须一起重置：删成功后组件不会卸载（只是换了 event 属性），
    // 漏掉它会让 deleting 永远停在 true —— 下一场的删除按钮一进来就转圈、取消也被 disabled 卡死。
    setConfirming(false); setTyped(''); setDelErr(null); setDeleting(false)
    setEditing(false)   // 切换场次时收起编辑弹窗
  }, [event.id])

  const fx = Number(event.face_fx_to_cny) || 1
  const cur = event.face_currency || 'CNY'

  // 票价按 face_price 分组，同价的区归一档；档内可能多票种(VIP/MG)。
  const byPrice = new Map()
  for (const t of tiers) {
    const key = t.face_price ?? '—'
    if (!byPrice.has(key)) byPrice.set(key, [])
    byPrice.get(key).push(t)
  }
  const priceGroups = [...byPrice.entries()].sort((a, b) => (b[0] === '—' ? -1 : a[0] === '—' ? 1 : b[0] - a[0]))

  // 待核对：报价截图自动 seed、还没人工确认的档（provisional=1）
  const pending = tiers.filter((t) => t.provisional)

  const meta = [
    ['艺人 / 团体', event.artist],
    ['巡演名', event.tour_name],
    ['城市', event.city],
    ['场馆', event.venue],
    ['场次日期', event.show_dates],
    ['票面币种', cur === 'CNY' ? '人民币 CNY' : `${cur}（×${fx} 折人民币）`],
  ].filter(([, v]) => v)

  return (
    <div>
      <div className="card">
        <div className="row">
          <h2>{event.artist}{event.tour_name ? ` · ${event.tour_name}` : ''}</h2>
          <div className="spacer" />
          <button className="btn sm" onClick={() => setEditing(true)}>✎ 编辑信息</button>
        </div>
        <div className="info-grid" style={{ marginTop: 12 }}>
          {meta.map(([k, v]) => (
            <div key={k} className="info-item">
              <div className="muted" style={{ fontSize: 12 }}>{k}</div>
              <div style={{ fontWeight: 600 }}>{v}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <div className="row"><h2>票价种类</h2><div className="spacer" /><span className="muted">{tiers.length} 个分区 / {priceGroups.length} 档</span></div>
        {tiers.length === 0 ? (
          <div className="empty"><div className="big">🎟️</div>还没有原价数据。去顶部「＋ 新建/海报」上传官方海报，自动读出各档原价。</div>
        ) : (
          <div className="table-scroll" style={{ marginTop: 8 }}>
            <table className="grid">
              <thead><tr><th>原价</th>{cur !== 'CNY' && <th>≈人民币</th>}<th>票种</th><th>覆盖分区</th></tr></thead>
              <tbody>
                {priceGroups.map(([price, list]) => {
                  // 档内再按票种名分组
                  const byName = new Map()
                  for (const t of list) { const n = t.tier_name || t.section_type || '—'; (byName.get(n) || byName.set(n, []).get(n)).push(t) }
                  return [...byName.entries()].map(([name, ts], j) => (
                    <tr key={`${price}-${j}`}>
                      {j === 0 && <td rowSpan={byName.size}><b>{price === '—' ? '—' : `${price} ${cur}`}</b></td>}
                      {cur !== 'CNY' && j === 0 && <td rowSpan={byName.size} className="muted">{price === '—' ? '—' : `¥${Math.round(price * fx)}`}</td>}
                      <td>{name !== '—' ? <span className="badge accent">{name}</span> : <span className="muted">—</span>}</td>
                      <td>
                        {ts.map((t) => t.section).filter(Boolean).join('、') || <span className="muted">—</span>}
                        {ts.some((t) => t.provisional) && <span className="badge warn" style={{ marginLeft: 6 }}>待核对</span>}
                      </td>
                    </tr>
                  ))
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* 待核对原价：上传报价时自动从报价截图 seed 的档，等人工一眼确认。海报之后再传会覆盖它（海报权威）。 */}
        {pending.length > 0 && (
          <div className="face-check">
            <div className="row" style={{ marginBottom: 6 }}>
              <div className="section-title">🕓 待核对原价 <span className="muted">· 来自报价截图自动填，请核对</span></div>
              <div className="spacer" />
              <button className="btn sm primary" disabled={busyTier != null} onClick={confirmAllTiers}>
                {busyTier === 'all' ? <span className="spin" /> : '全部确认无误'}
              </button>
            </div>
            {tierMsg && <div className={`notice ${tierMsg.startsWith('✓') ? 'ok' : 'err'}`}>{tierMsg}</div>}
            {pending.map((t) => (
              <div key={t.id} className="face-check-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{t.section}</b>{' '}
                  {editTier?.id === t.id ? (
                    <input className="inp" type="number" step="1" style={{ width: 120 }} autoFocus
                      value={editTier.value} onChange={(e) => setEditTier({ id: t.id, value: e.target.value })} />
                  ) : (
                    <>原价 <b>{t.face_price} {cur}</b></>
                  )}
                  <span className="muted" style={{ marginLeft: 6 }}>{t.source_excerpt || '来自报价截图'}</span>
                </div>
                {editTier?.id === t.id ? (
                  <>
                    <button className="btn sm primary" disabled={busyTier != null} onClick={saveTierEdit}>
                      {busyTier === t.id ? <span className="spin" /> : '保存'}
                    </button>
                    <button className="btn sm" onClick={() => setEditTier(null)}>取消</button>
                  </>
                ) : (
                  <>
                    <button className="btn sm" disabled={busyTier != null} onClick={() => confirmOneTier(t)}>
                      {busyTier === t.id ? <span className="spin" /> : '✓ 确认'}
                    </button>
                    <button className="btn sm" disabled={busyTier != null} onClick={() => setEditTier({ id: t.id, value: t.face_price ?? '' })}>✎ 改价</button>
                    <button className="btn sm danger" disabled={busyTier != null} onClick={() => removeOneTier(t)}>✕ 删</button>
                  </>
                )}
              </div>
            ))}
          </div>
        )}

        {/* 报价截图校对：黄牛报价表里常带原价列且解析准，用它反查海报解析的错。人工点了才写库。 */}
        {faceSug.length > 0 && (
          <div className="face-check">
            <div className="section-title" style={{ marginBottom: 6 }}>📋 报价截图校对 <span className="muted">· 报价表里的原价和上面对不上的区</span></div>
            {faceMsg && <div className={`notice ${faceMsg.startsWith('✓') ? 'ok' : 'err'}`}>{faceMsg}</div>}
            {faceSug.map((s) => (
              <div key={s.section} className="face-check-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{s.section}</b>{' '}
                  {s.kind === 'missing'
                    ? <>上面没有这个区，但 <b>{s.votes}</b> 条报价说原价是 <b>{s.quote_face} {cur}</b></>
                    : <><b>{s.votes}</b> 条报价说原价是 <b>{s.quote_face} {cur}</b>，海报解析写的是 {s.tier_faces.join(' / ')} {cur}</>}
                  {s.votes < s.total && <span className="muted">（另 {s.total - s.votes} 条报价说法不同）</span>}
                  <span className="muted" style={{ marginLeft: 6 }}>
                    依据：{s.evidence.slice(0, 3).map((e2, i) => (
                      <a key={i} href="#" onClick={(ev) => { ev.preventDefault(); setSrc(e2) }} style={{ marginRight: 6 }}>
                        {e2.seller_label || '报价'}#{e2.listing_id}
                      </a>
                    ))}
                  </span>
                </div>
                {s.multi_tier ? (
                  <span className="badge warn">该区有多档票价，请到海报确认页人工核对</span>
                ) : s.confident ? (
                  <button className="btn sm" disabled={applying != null} onClick={() => acceptFace(s)}>
                    {applying === s.section ? <span className="spin" /> : `采纳 ${s.quote_face}`}
                  </button>
                ) : (
                  <span className="badge dim">仅 1 条报价提及，存疑</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <div className="row"><h2>座位图 / 官方海报</h2><div className="spacer" /><span className="muted">{posters.length} 张</span></div>
        {posters.length === 0 ? (
          <div className="empty"><div className="big">🗺️</div>还没有海报。去「＋ 新建/海报」上传官方购票海报即可在这里查看座位图。</div>
        ) : (
          <div className="thumb-row" style={{ marginTop: 8 }}>
            {posters.map((p) => (
              <img key={p.id} className="poster-thumb thumb-240" src={p.file_url} alt="海报" onClick={() => setZoom(p.file_url)} />
            ))}
          </div>
        )}
      </div>

      {/* 危险操作：删整场。放概览页底部，删之前能看清上面摊开的这场信息。 */}
      <div className="card danger-zone">
        <h2>危险操作</h2>
        <div className="muted" style={{ marginTop: 4 }}>
          删除这场演唱会会<b>一并删掉</b>：
          {event.listing_count ?? 0} 条报价快照 · {event.upload_count ?? 0} 张上传原图 ·
          {' '}{event.tier_count ?? 0} 条原价基准 · {event.watch_count ?? 0} 个关注位置。
          <b>删了就没了 —— 没有备份，价格历史无法重建。</b>
        </div>

        {!confirming ? (
          <button className="btn danger" style={{ marginTop: 12 }} onClick={() => { setConfirming(true); setTyped(''); setDelErr(null) }}>
            🗑 删除这场演唱会
          </button>
        ) : (
          <div style={{ marginTop: 12 }}>
            {delErr && <div className="notice err">{delErr}</div>}
            <div className="muted" style={{ marginBottom: 8 }}>
              确认删除请手打艺人名 <b>{event.artist}</b>：
            </div>
            <div className="row">
              <input className="inp" style={{ maxWidth: 200 }} value={typed} autoFocus
                placeholder={event.artist} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn danger" disabled={typed.trim() !== event.artist || deleting}
                onClick={doDelete}>
                {deleting ? <span className="spin" /> : '永久删除'}
              </button>
              {/* 取消永不禁用：万一请求卡住，用户至少能退出来，不会被转圈锁死 */}
              <button className="btn" onClick={() => { setConfirming(false); setDeleting(false) }}>取消</button>
            </div>
          </div>
        )}
      </div>

      {zoom && (
        <div className="zoom-overlay" onClick={() => setZoom(null)}><img src={zoom} alt="放大" /></div>
      )}
      {src && <SourceViewer uploadId={src.upload_id} excerpt={src.source_excerpt} bbox={src.source_bbox} onClose={() => setSrc(null)} />}
      {editing && (
        <EditEventModal event={event} onClose={() => setEditing(false)} onSaved={(u) => onUpdated?.(u)} />
      )}
    </div>
  )
}
