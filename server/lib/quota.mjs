// 解析代理的轻量防刷：每装机每日配额 + 全局每日上限。
//
// ⚠️ 这是「轻」级别的防护，明确的能力边界（别高估它）：
//   - 装机 ID 是客户端自己生成的匿名 UUID，**刷新它零成本** → 挡得住误用和顺手薅，
//     挡不住蓄意刷量。真正的硬兜底是**百炼控制台的账户消费上限**，务必去设。
//   - 计数在内存里，进程重启即清零。免费层（Render 等）会休眠/重启，
//     所以全局上限实际是「每次唤醒后的上限」，偏松。要严格就得挂持久存储，
//     但那就得付费买盘——对 ~100 人的规模不值得，用消费上限兜更省。
//
// 时间统一由调用方传入 `now`，便于测试跨天而不用假时钟。

const DAY_MS = 24 * 60 * 60 * 1000

// UTC+8 的自然日（用户和百炼账单都在国内时区，跨天点对齐才不困惑）
export function dayKey(now) {
  return Math.floor((now + 8 * 60 * 60 * 1000) / DAY_MS)
}

// 下一个跨天点距 now 还有多少秒（给 429 的 Retry-After）
export function secondsUntilNextDay(now) {
  const shifted = now + 8 * 60 * 60 * 1000
  return Math.ceil((DAY_MS - (shifted % DAY_MS)) / 1000)
}

// perInstallDaily: 单个装机每日次数；globalDaily: 全局每日次数（保护你的 API 账单）
export function createQuota({ perInstallDaily = 30, globalDaily = 1500 } = {}) {
  let day = null
  let globalUsed = 0
  const perInstall = new Map()

  const rollover = (now) => {
    const d = dayKey(now)
    if (d === day) return
    day = d
    globalUsed = 0
    perInstall.clear()
  }

  return {
    // 尝试占用一次额度。返回 { ok:true, ... } 或 { ok:false, code, message, retryAfterSec }。
    admit(installId, now = Date.now()) {
      rollover(now)
      if (!installId) {
        return { ok: false, code: 'no_install_id', message: '缺少装机标识（X-Install-Id）。', retryAfterSec: 0 }
      }
      if (globalUsed >= globalDaily) {
        return {
          ok: false,
          code: 'global_quota',
          message: '今日整体解析额度已用完（这是为控制 API 成本设的上限），明天再来或自备 API Key 本地解析。',
          retryAfterSec: secondsUntilNextDay(now),
        }
      }
      const used = perInstall.get(installId) || 0
      if (used >= perInstallDaily) {
        return {
          ok: false,
          code: 'install_quota',
          message: `今日解析次数已达上限（${perInstallDaily} 次/天）。明天再来，或在设置里填自己的 API Key 走本地解析。`,
          retryAfterSec: secondsUntilNextDay(now),
        }
      }
      perInstall.set(installId, used + 1)
      globalUsed += 1
      return { ok: true, installUsed: used + 1, installLimit: perInstallDaily, globalUsed, globalLimit: globalDaily }
    },

    // 上游自己挂了（超时/5xx）不该算用户头上——把刚占的额度还回去。
    refund(installId, now = Date.now()) {
      rollover(now)
      const used = perInstall.get(installId) || 0
      if (used > 0) perInstall.set(installId, used - 1)
      if (globalUsed > 0) globalUsed -= 1
    },

    stats(now = Date.now()) {
      rollover(now)
      return { day, globalUsed, globalLimit: globalDaily, installs: perInstall.size, perInstallDaily }
    },
  }
}
