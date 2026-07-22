import { useState } from 'react'
import { updateEvent } from '../api.js'
// 汇率默认值用后端那份唯一事实源，避免前后端两套漂移
import { FX_DEFAULT, CURRENCIES } from '../../server/lib/eventinfo.mjs'

// 编辑演唱会基本信息（概览页「✎ 编辑」）。只改基本信息，不碰海报/原价——
// 那套走「＋新建/海报」的确认流。字段布局与 EventModal 第一步保持一致。
export default function EditEventModal({ event, onClose, onSaved }) {
  const [form, setForm] = useState({
    artist: event.artist || '',
    tour_name: event.tour_name || '',
    city: event.city || '',
    venue: event.venue || '',
    show_dates: event.show_dates || '',
    face_currency: event.face_currency || 'CNY',
    face_fx_to_cny: event.face_fx_to_cny ?? 1,
  })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  async function save() {
    if (!form.artist.trim()) { setErr('艺人/团体必填'); return }
    setErr(null); setBusy(true)
    try {
      const updated = await updateEvent(event.id, form)
      await onSaved?.(updated)
      onClose()
    } catch (e) { setErr(e.message); setBusy(false) }
  }

  return (
    <div className="overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>✎ 编辑演唱会信息</strong>
          <div className="spacer" />
          <button className="btn sm" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          {err && <div className="notice err">{err}</div>}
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
              <select className="inp" value={form.face_currency}
                onChange={(e) => { const c = e.target.value; setForm({ ...form, face_currency: c, face_fx_to_cny: FX_DEFAULT[c] ?? form.face_fx_to_cny }) }}>
                {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.label}</option>)}
              </select>
            </label>
            <label className="field" style={{ maxWidth: 200 }}>票面→人民币汇率
              <input className="inp" type="number" step="0.0001" value={form.face_fx_to_cny}
                onChange={(e) => setForm({ ...form, face_fx_to_cny: e.target.value })} />
            </label>
            <span className="muted">黄牛售价本身是人民币；票面是当地价，用汇率折算才能算加价倍数。</span>
          </div>
          <div className="muted" style={{ marginTop: 14, fontSize: 12 }}>
            只改基本信息。各区原价/海报请在顶部「＋ 新建/海报」的海报确认流里改。
          </div>
          <div className="row" style={{ marginTop: 16 }}>
            <button className="btn primary" onClick={save} disabled={busy}>
              {busy ? <span className="spin" /> : '保存'}
            </button>
            <button className="btn" onClick={onClose} disabled={busy}>取消</button>
          </div>
        </div>
      </div>
    </div>
  )
}
