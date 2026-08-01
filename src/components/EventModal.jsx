import { useState } from 'react'
import { createEvent } from '../api.js'
import { FX_DEFAULT, CURRENCIES } from '../../server/lib/eventinfo.mjs'

// 新建演唱会。**只管建场**——海报解析已移到【概览】页内联的 PosterPanel
// （解析是 5~10 分钟的后台任务，弹窗一关进度就没了，不适合承载）。
export default function EventModal({ onClose, onCreated }) {
  const [form, setForm] = useState({ artist: '', tour_name: '', city: '', venue: '', show_dates: '', face_currency: '', face_fx_to_cny: '' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  async function doCreate() {
    if (!form.artist.trim()) { setErr('艺人/团体必填'); return }
    if (!form.face_currency) { setErr('\u7968\u9762\u5e01\u79cd\u5fc5\u9009'); return }
    if (!Number.isFinite(Number(form.face_fx_to_cny)) || Number(form.face_fx_to_cny) <= 0) {
      setErr('\u7968\u9762\u6c47\u7387\u5fc5\u987b\u5927\u4e8e 0'); return
    }
    setErr(null); setBusy(true)
    try {
      const ev = await createEvent(form)
      await onCreated(ev.id)   // reload 并切到新场次
      onClose()
    }
    catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // 故意不给 overlay 加 onClick：点窗口外自动关闭会误触，填一半的表单就没了
  return (
    <div className="overlay">
      <div className="modal" onClick={(e) => e.stopPropagation()} >
        <div className="modal-head">
          <strong>新建演唱会</strong>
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
                  {busy ? <span className="spin" /> : '创建'}
                </button>
              </div>

        </div>
      </div>

    </div>
  )
}
