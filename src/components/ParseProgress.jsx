// 解析进度条（海报 + 报价表共用）。纯展示，进度算法在 src/lib/parseProgress.js。
import { ETA_SECONDS, humanElapsed, progressPct, remainingHint } from '../lib/parseProgress.js'

export default function ParseProgress({ kind = 'table', waited = 0, label, hint, onCancel, cancelLabel = '✕ 取消解析' }) {
  const eta = ETA_SECONDS[kind] ?? ETA_SECONDS.table
  const pct = progressPct(waited, eta)
  return (
    <div className="parse-progress">
      <div className="parse-progress-head">
        <span className="spin" />
        <b>{label || (kind === 'poster' ? '正在解析海报…' : '正在解析报价表…')}</b>
        <span className="muted">已等 {humanElapsed(waited)} · {remainingHint(waited, eta)}</span>
        {onCancel && <button className="btn xs" onClick={onCancel}>{cancelLabel}</button>}
      </div>
      <div className="parse-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="parse-bar-fill" style={{ width: `${pct}%` }} />
      </div>
      {hint && <div className="muted parse-progress-hint">{hint}</div>}
    </div>
  )
}
