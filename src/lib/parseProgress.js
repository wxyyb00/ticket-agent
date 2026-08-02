// 解析进度的**单一事实源**：预计耗时 + 进度百分比算法。
// 海报确认页和上传页都用它，别各写一份（写两份必然漂移）。

// 各类解析的**实测**典型耗时（秒）。改模型后要一并更新这里，否则进度条会明显不准。
//   poster: 豆包 ark 实测 401~554s（三张真海报）
//   table : qwen3-vl-flash-2026-01-22 + PARSE_MAX_TOKENS=16000，102 行长表实测 184s
export const ETA_SECONDS = { poster: 480, table: 190 }

// 进度百分比。**故意不让它走到 100%**——真实耗时波动很大（同一张图 184s~550s 都可能），
// 走满了却还没结果会让用户以为卡死。所以：
//   - 到 ETA 之前按比例推进，但封顶 90%
//   - 超出 ETA 后进入「慢速爬升」，无限逼近 99% 但永远不到 100
//   - 只有真的 done 了才由调用方置 100
export function progressPct(waitedSec, etaSec) {
  const eta = Math.max(1, Number(etaSec) || 1)
  const w = Math.max(0, Number(waitedSec) || 0)
  if (w <= eta) return Math.min(90, Math.round((w / eta) * 90))
  // 超时部分每多等一个 ETA，把剩下的 9% 吃掉一半
  const over = (w - eta) / eta
  return Math.min(99, Math.round(90 + 9 * (1 - Math.pow(0.5, over))))
}

// 「已等 3分12秒」这种人话
export function humanElapsed(sec) {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s} 秒`
  const m = Math.floor(s / 60)
  const r = s % 60
  return r ? `${m} 分 ${r} 秒` : `${m} 分`
}

// 还要等多久的粗略提示；超出预计后不再报数字（报了也不准，反而失信）
export function remainingHint(waitedSec, etaSec) {
  const left = Math.round((Number(etaSec) || 0) - (Number(waitedSec) || 0))
  return left > 5 ? `预计还要 ${humanElapsed(left)}` : '比预计久了一些，仍在解析'
}
