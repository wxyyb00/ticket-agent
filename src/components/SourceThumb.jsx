// 溯源缩略图：把来源截图裁到"该行"的位置（用 source_bbox），比文字标签好认。
// bbox = [x,y,w,h]（相对 0~1）。用 CSS background 的"分数裁剪"技巧，无需知道原图尺寸：
//   background-size:   (100/w)% (100/h)%     → 让 bbox 区域填满容器
//   background-position: x/(1-w)*100% y/(1-h)*100%
// bbox 缺失 → 显示整表(cover)。无图(文本来源) → 文字占位。
export default function SourceThumb({ fileUrl, bbox, width = 200, height = 46, onClick, title, fallbackText }) {
  let box = null
  if (bbox) {
    try { box = typeof bbox === 'string' ? JSON.parse(bbox) : bbox } catch { box = null }
  }
  const valid = Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === 'number')
    && box[2] > 0 && box[2] < 1 && box[3] > 0 && box[3] < 1

  const style = { width, height, borderRadius: 8, border: '1px solid var(--border)', cursor: onClick ? 'zoom-in' : 'default', flexShrink: 0 }

  // 文本来源：直接把粘贴内容的头几行当"缩略图"，比一个"文本"字样好认得多。
  if (!fileUrl) {
    const preview = String(fallbackText || '').trim()
    return (
      <div className="src-thumb src-thumb-text" style={style} onClick={onClick} title={title || preview.slice(0, 200)}>
        {preview ? <pre className="text-preview">{preview}</pre> : <span>文本</span>}
      </div>
    )
  }
  const bg = valid
    ? {
        backgroundImage: `url(${fileUrl})`,
        backgroundSize: `${100 / box[2]}% ${100 / box[3]}%`,
        backgroundPosition: `${(box[0] / (1 - box[2])) * 100}% ${(box[1] / (1 - box[3])) * 100}%`,
        backgroundRepeat: 'no-repeat',
      }
    : { backgroundImage: `url(${fileUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' }
  return <div className="src-thumb" style={{ ...style, ...bg }} onClick={onClick} title={title} />
}
