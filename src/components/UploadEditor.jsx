import { useEffect, useState } from 'react'
import { getUploadListings, confirmListings, patchListing, deleteListing, deleteUpload, patchUpload, getSellers } from '../api.js'

const today = () => new Date().toISOString().slice(0, 10)
const BLANK = () => ({ show_date: '', section: '', section_scope: 'exact', row_label: '', seat_no: '', quantity: '', face_price: '', price: '', status: 'available', note: '', source_excerpt: '手动录入' })

// 纠错抽屉：新建(upload=null) 或 编辑已上传的一张表。改行/删行/加行/改整表来源与报价日期/删整表。
export default function UploadEditor({ event, upload, onClose, onSaved }) {
  const isNew = !upload
  const [rows, setRows] = useState(isNew ? [BLANK()] : null)
  const [seller, setSeller] = useState(upload?.seller_label || '')
  const [qdate, setQdate] = useState(upload?.quote_date || today())
  // 已有表名下拉：差一个空格就是另一根线，选已有的能从源头挡脏表名。newName=选了「＋新表名」
  const [sellers, setSellers] = useState([])
  const [newName, setNewName] = useState(false)
  const [deleted, setDeleted] = useState([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [zoom, setZoom] = useState(false)

  useEffect(() => {
    getSellers(event.id).then(setSellers).catch(() => setSellers([]))
  }, [event.id])

  useEffect(() => {
    if (isNew) return
    getUploadListings(upload.id).then((ls) => setRows(ls.map((l) => ({
      id: l.id, show_date: l.show_date || '', section: l.section || '', section_scope: l.section_scope || 'exact', row_label: l.row_label || '',
      seat_no: l.seat_no || '', quantity: l.quantity ?? '', face_price: l.face_price ?? '',
      price: l.price ?? '', status: l.status || 'available', note: l.note || '', source_excerpt: l.source_excerpt || '',
    })))).catch((e) => setErr(e.message))
  }, [upload?.id])

  const upd = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  const del = (i) => {
    const r = rows[i]
    if (r.id) setDeleted([...deleted, r.id])
    setRows(rows.filter((_, j) => j !== i))
  }
  const addRow = () => setRows([...rows, BLANK()])

  async function save() {
    setBusy(true); setErr(null)
    try {
      if (isNew) {
        await confirmListings({ event_id: event.id, rows: rows.map((r) => ({ ...r, row: r.row_label })), seller_label: seller || null, quote_date: qdate })
      } else {
        // 改已有行
        for (const r of rows.filter((x) => x.id)) {
          await patchListing(r.id, {
            show_date: r.show_date, section: r.section, section_scope: r.section_scope, row_label: r.row_label, seat_no: r.seat_no,
            quantity: r.quantity, face_price: r.face_price, price: r.price, status: r.status, note: r.note,
          })
        }
        // 删行
        for (const id of deleted) await deleteListing(id)
        // 追加新行到这张表
        const fresh = rows.filter((x) => !x.id)
        if (fresh.length) await confirmListings({ upload_id: upload.id, event_id: event.id, rows: fresh.map((r) => ({ ...r, row: r.row_label })), seller_label: seller || null, quote_date: qdate })
        // 整表元信息（来源标签 / 报价日期）+ 级联重算指纹
        await patchUpload(upload.id, { seller_label: seller || null, quote_date: qdate })
      }
      await onSaved()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  async function removeTable() {
    if (!confirm('删除整张表及其所有报价？')) return
    setBusy(true)
    try { await deleteUpload(upload.id); await onSaved() }
    catch (e) { setErr(e.message); setBusy(false) }
  }

  // 故意不给 overlay 加 onClick：点窗口外自动关闭会误触，填一半的表单就没了
  return (
    <div className="overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 1000 }}>
        <div className="modal-head">
          <strong>{isNew ? '✍️ 手动录入一张表' : '🔧 纠错 / 编辑'}</strong>
          <div className="spacer" />
          {!isNew && <button className="btn sm ghost" onClick={removeTable} disabled={busy}>🗑 删除整张表</button>}
          <button className="btn sm" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          {err && <div className="notice err">{err}</div>}
          <div className="row" style={{ gap: 12, alignItems: 'flex-end' }}>
            <label className="field grow" style={{ maxWidth: 300 }}>来源 / 卖家标签（哪张表）
              {sellers.length > 0 && !newName ? (
                // 有已有表名时优先下拉：选已有 = 精确沿用，避免手打出「只差一个空格」的新表
                <select className="inp" value={sellers.includes(seller) ? seller : '__new__'}
                  onChange={(e) => {
                    if (e.target.value === '__new__') { setNewName(true); if (sellers.includes(seller)) setSeller('') }
                    else setSeller(e.target.value)
                  }}>
                  {!sellers.includes(seller) && <option value="__new__">{seller ? `（新表）${seller}` : '— 选择已有表 —'}</option>}
                  {sellers.map((s) => <option key={s} value={s}>{s}</option>)}
                  {sellers.includes(seller) && <option value="__new__">＋ 新表名…</option>}
                </select>
              ) : (
                <input className="inp" value={seller} autoFocus={newName}
                  onChange={(e) => setSeller(e.target.value)} placeholder="如 PPW曼谷(粉色表)" />
              )}
            </label>
            {sellers.length > 0 && newName && (
              <button className="btn sm ghost" onClick={() => setNewName(false)} title="回到已有表名下拉">↩ 选已有表</button>
            )}
            <label className="field" style={{ maxWidth: 180 }}>报价日期
              <input className="inp" type="date" value={qdate} onChange={(e) => setQdate(e.target.value)} />
            </label>
          </div>

          <div className="row" style={{ alignItems: 'flex-start', marginTop: 14, gap: 16 }}>
            {upload?.file_url ? (
              <img className="poster-thumb thumb-240" src={upload.file_url} alt="原图" onClick={() => setZoom(true)} />
            ) : upload?.raw_text ? (
              // 文本来源没有原图：把粘贴的原文摆在同一个位置，方便逐行对照右表
              <div className="thumb-240">
                <div className="muted" style={{ fontSize: 12, marginBottom: 4 }}>粘贴的原文</div>
                <pre className="src-text raw-text-pane">{upload.raw_text}</pre>
              </div>
            ) : null}
            <div className="table-scroll grow">
              <table className="grid">
                <thead><tr><th>日期</th><th>区</th><th>排</th><th>座位</th><th>张</th><th>票面</th><th>售价¥</th><th>状态</th><th>备注</th><th></th></tr></thead>
                <tbody>
                  {(rows || []).map((r, i) => (
                    <tr key={r.id ?? `new${i}`}>
                      <td><input className="cell" style={{ minWidth: 56 }} value={r.show_date} onChange={(e) => upd(i, 'show_date', e.target.value)} /></td>
                      <td>
                        <select className="cell" value={r.section_scope === 'face_tier_random' ? '__random__' : '__exact__'}
                          onChange={(e) => upd(i, 'section_scope', e.target.value === '__random__' ? 'face_tier_random' : 'exact')}>
                          <option value="__exact__">具体区</option><option value="__random__">票面档随机</option>
                        </select>
                        {r.section_scope !== 'face_tier_random' && <input className="cell" style={{ minWidth: 52 }} value={r.section} onChange={(e) => upd(i, 'section', e.target.value)} />}
                      </td>
                      <td><input className="cell" style={{ minWidth: 46 }} value={r.row_label} onChange={(e) => upd(i, 'row_label', e.target.value)} /></td>
                      <td><input className="cell" style={{ minWidth: 46 }} value={r.seat_no} onChange={(e) => upd(i, 'seat_no', e.target.value)} /></td>
                      <td><input className="cell" style={{ minWidth: 34 }} value={r.quantity} onChange={(e) => upd(i, 'quantity', e.target.value)} /></td>
                      <td><input className="cell" style={{ minWidth: 54 }} value={r.face_price} onChange={(e) => upd(i, 'face_price', e.target.value)} /></td>
                      <td><input className="cell" style={{ minWidth: 62 }} value={r.price} onChange={(e) => upd(i, 'price', e.target.value)} /></td>
                      <td>
                        <select className="cell" value={r.status} onChange={(e) => upd(i, 'status', e.target.value)}>
                          <option value="available">在售</option><option value="sold">已售</option>
                        </select>
                      </td>
                      <td><input className="cell" style={{ minWidth: 90 }} value={r.note} onChange={(e) => upd(i, 'note', e.target.value)} /></td>
                      <td><button className="btn sm ghost" onClick={() => del(i)}>✕</button></td>
                    </tr>
                  ))}
                  {!rows && <tr><td colSpan={10}><span className="spin" /> 加载中…</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          <div className="row" style={{ marginTop: 14 }}>
            <button className="btn sm" onClick={addRow} disabled={!rows}>＋ 加一行</button>
            <div className="spacer" />
            <button className="btn" onClick={onClose}>取消</button>
            <button className="btn primary" onClick={save} disabled={busy || !rows || rows.length === 0}>
              {busy ? <span className="spin" /> : isNew ? `入库 ${rows?.length || 0} 条` : '保存修改'}
            </button>
          </div>
        </div>
      </div>
      {zoom && upload?.file_url && (
        <div className="zoom-overlay" onClick={() => setZoom(false)}><img src={upload.file_url} alt="放大" /></div>
      )}
    </div>
  )
}
