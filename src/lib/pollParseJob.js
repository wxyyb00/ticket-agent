// 轮询后台解析任务直到结算。**唯一一份轮询实现**——
// useParseJob（海报确认页，声明式）和 api.js 的 parseImageJob（上传页，顺序批量要 await）
// 都从这里走，别再各写一份。
import { getParseJob } from '../api.js'

export const POLL_MS = 3000

// 返回 { status:'done'|'failed'|'cancelled', result?, error?, raw? }
// onTick(waitedSec) 每轮回调一次，喂进度条；shouldStop() 返回 true 则提前退出（组件卸载/用户取消）。
export async function pollUntilSettled(jobId, { onTick, pollMs = POLL_MS, shouldStop } = {}) {
  const t0 = Date.now()
  // 首轮快一点，短任务（文本解析可能几秒）不至于干等 3 秒
  let delay = 500
  for (;;) {
    await new Promise((r) => setTimeout(r, delay))
    delay = pollMs
    if (shouldStop?.()) return { status: 'cancelled' }
    onTick?.(Math.round((Date.now() - t0) / 1000))
    try {
      const job = await getParseJob(jobId)
      if (job.status === 'done') return { status: 'done', result: job.result }
      if (job.status === 'failed') return { status: 'failed', error: job.error, raw: job.raw }
      if (job.status === 'cancelled') return { status: 'cancelled' }
    } catch {
      // 单次轮询失败（网络抖动/任务过期）不终止，下一轮再试。
      // 任务真丢了会一直 404，用户可以重传——比在这里判死更宽容。
    }
  }
}
