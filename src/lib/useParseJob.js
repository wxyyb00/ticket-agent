// 轮询后台解析任务的共享 hook（海报确认页用；上传页因为要顺序批量 await，
// 走 api.js 的 parseImageJob）。两者的轮询核心都在 pollParseJob.js，只有一份。
import { useEffect, useRef, useState } from 'react'
import { pollUntilSettled } from './pollParseJob.js'

export function useParseJob(jobId, { onDone, onFailed } = {}) {
  const [waited, setWaited] = useState(0)
  // 回调放 ref：调用方通常传内联箭头函数，直接进依赖数组会导致每次渲染都重启轮询。
  const cb = useRef({ onDone, onFailed })
  cb.current = { onDone, onFailed }

  useEffect(() => {
    if (!jobId) { setWaited(0); return }
    let alive = true
    pollUntilSettled(jobId, {
      onTick: (s) => { if (alive) setWaited(s) },
      shouldStop: () => !alive,
    }).then((out) => {
      if (!alive) return
      if (out.status === 'done') cb.current.onDone?.(out.result)
      else if (out.status === 'failed') cb.current.onFailed?.(out.error, out.raw)
    })
    return () => { alive = false }
  }, [jobId])

  return { waited }
}
