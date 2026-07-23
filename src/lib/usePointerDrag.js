import { useRef, useState } from 'react'

// 统一的指针拖拽（鼠标/触屏同一套，不引第三方库）。三处复用：
// EventModal 改档、UploadPage 归类、InfoPage 校对档位。
// tap-vs-drag 靠位移阈值区分：位移小 = 点击（交调用方，用 justDragged() 抑制那次 click），
// 拖到某个 drop 目标才提交 onDrop。
//
// 用法：
//   const drag = usePointerDrag({ onDrop: (data, overKey, e) => {...} })
//   拖拽容器：   <div {...drag.zoneProps}>
//   每个 drop 区： ref={drag.targetRef(key)}   （key 唯一标识该区：下标或字符串都行）
//   每个可拖项：   onPointerDown={(e) => drag.start(e, data)}
//   拖拽中态：     drag.dragging（当前 data 或 null）、drag.over（悬停的 key 或 null）
//   点击守卫：     onClick={() => { if (drag.justDragged()) return; ... }}
export function usePointerDrag({ threshold = 6, onDrop } = {}) {
  const ref = useRef(null)                 // { data, startX, startY, moved, over }
  const justDraggedRef = useRef(false)
  const targets = useRef(new Map())        // key → DOM 元素
  const [dragging, setDragging] = useState(null)
  const [over, setOver] = useState(null)

  const targetRef = (key) => (el) => { if (el) targets.current.set(key, el); else targets.current.delete(key) }

  const start = (e, data) => {
    e.currentTarget.setPointerCapture?.(e.pointerId)
    justDraggedRef.current = false
    ref.current = { data, startX: e.clientX, startY: e.clientY, moved: false, over: null }
    setDragging(data)
  }
  const onPointerMove = (e) => {
    const st = ref.current
    if (!st) return
    if (!st.moved && (Math.abs(e.clientX - st.startX) > threshold || Math.abs(e.clientY - st.startY) > threshold)) st.moved = true
    if (!st.moved) return
    let hit = null
    for (const [key, el] of targets.current) {
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { hit = key; break }
    }
    st.over = hit
    setOver(hit)
  }
  const finish = (e) => {
    const st = ref.current
    ref.current = null
    setDragging(null); setOver(null)
    if (!st || !st.moved) return
    justDraggedRef.current = true
    if (st.over != null) onDrop?.(st.data, st.over, e)
  }

  return {
    dragging, over,
    justDragged: () => justDraggedRef.current,
    targetRef, start,
    zoneProps: { onPointerMove, onPointerUp: finish, onPointerCancel: finish },
  }
}
