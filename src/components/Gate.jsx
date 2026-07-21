import { useState } from 'react'
import { login } from '../api.js'

// 口令门（单用户）。只在后端设了 APP_PASSCODE 且当前 cookie 没通过时出现。
export default function Gate({ onPass }) {
  const [passcode, setPasscode] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  async function submit(e) {
    e.preventDefault()
    if (!passcode.trim() || busy) return
    setBusy(true); setErr(null)
    try {
      await login(passcode)
      onPass()
    } catch (e2) {
      setErr(e2.message)
      setPasscode('')
    } finally { setBusy(false) }
  }

  return (
    <div className="app" style={{ maxWidth: 400, paddingTop: 80 }}>
      <form className="card" onSubmit={submit}>
        <div style={{ textAlign: 'center', marginBottom: 16 }}>
          <div style={{ fontSize: 40 }}>🎫</div>
          <h2>抢票比价</h2>
          <div className="muted">输入口令继续</div>
        </div>
        {err && <div className="notice err">{err}</div>}
        <label className="field">口令
          <input className="inp" type="password" autoFocus value={passcode}
            onChange={(e) => setPasscode(e.target.value)} placeholder="……" />
        </label>
        <button className="btn primary" type="submit" disabled={busy || !passcode.trim()}
          style={{ width: '100%', marginTop: 14 }}>
          {busy ? <span className="spin" /> : '进入'}
        </button>
      </form>
    </div>
  )
}
