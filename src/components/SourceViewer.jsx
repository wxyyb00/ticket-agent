import { useEffect, useState } from 'react'
import { getUpload } from '../api.js'

// 溯源弹窗：给定 upload_id + 该结论依据的原文 excerpt（可选 bbox），
// 打开原图并画框 / 展示原文并高亮，让用户核对结论来自哪张图哪条文字。
export default function SourceViewer({ uploadId, excerpt, bbox, onClose }) {
  const [upload, setUpload] = useState(null)
  const [err, setErr] = useState(null)

  useEffect(() => {
    let alive = true
    getUpload(uploadId).then((u) => alive && setUpload(u)).catch((e) => alive && setErr(e.message))
    return () => { alive = false }
  }, [uploadId])

  // bbox 为相对比例 [x,y,w,h]（0~1），换算成百分比定位。
  const box = bbox ? (() => { try { return JSON.parse(bbox) } catch { return null } })() : null

  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>🔎 来源核对</strong>
          {excerpt && <span className="excerpt">{excerpt}</span>}
          <div className="spacer" />
          <button className="btn sm" onClick={onClose}>关闭</button>
        </div>
        <div className="modal-body">
          {err && <div className="notice err">加载来源失败：{err}</div>}
          {!upload && !err && <div className="muted"><span className="spin" /> 加载中…</div>}
          {upload?.source_type !== 'text' && upload?.file_url && (
            <div className="src-img-wrap">
              <img src={upload.file_url} alt="来源原图" />
              {box && Array.isArray(box) && (
                <div className="bbox" style={{
                  left: `${box[0] * 100}%`, top: `${box[1] * 100}%`,
                  width: `${box[2] * 100}%`, height: `${box[3] * 100}%`,
                }} />
              )}
            </div>
          )}
          {upload?.source_type === 'text' && (
            <HighlightedText text={upload.raw_text || ''} excerpt={excerpt} />
          )}
          {upload && (
            <div className="muted" style={{ marginTop: 12 }}>
              来自上传 #{upload.id} · {upload.source_type === 'text' ? '粘贴文本' : upload.source_type === 'poster' ? '官方海报' : '截图'}
              {upload.original_filename ? ` · ${upload.original_filename}` : ''} · {upload.created_at}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function HighlightedText({ text, excerpt }) {
  if (!excerpt || !text.includes(excerpt)) return <div className="src-text">{text}</div>
  const i = text.indexOf(excerpt)
  return (
    <div className="src-text">
      {text.slice(0, i)}
      <span className="excerpt">{excerpt}</span>
      {text.slice(i + excerpt.length)}
    </div>
  )
}
