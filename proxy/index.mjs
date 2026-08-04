// 解析代理（feat-023 方案B 的托管侧）。
//
// 存在的唯一理由：**让用户不必自备百炼 API Key**。它持有 Key、代为调模型，
// 然后把模型返回的 JSON 原样交还给用户本机的 app。
//
// 硬性设计约束（改这个文件前先读）：
//   - **无状态、不落盘**：不连 SQLite、不写文件、不记日志正文。用户的报价表数据
//     全程只在他自己电脑上，本服务只是「借一次 Key」的转发站。图片进内存、用完即弃。
//   - **不做业务**：归一化(splitSections)、sanity 检查、入库、补全场次信息，
//     全部留在用户本机的 server/index.mjs。这里只负责「调模型 + 还原始 JSON」。
//   - **prompt 与 JSON 契约不复制**：直接 import 产品的 server/parse.mjs（DRY）。
//     改 prompt 只有那一处，代理自动跟着走。
//
// 起服务：npm run proxy（本地）；部署见 deploy/proxy.md。
import 'dotenv/config'
import express from 'express'
import { parseListings, parsePoster } from '../server/parse.mjs'
import { config } from '../server/llm.mjs'
import { createQuota } from '../server/lib/quota.mjs'

// ⚠️ 只认 PROXY_PORT，**故意不回退到 PORT**：本地 .env 里的 PORT 是主服务(8788)的，
// 回退会让 `npm run proxy` 悄悄抢占主服务端口（实测踩过）。部署到 Render 等平台时
// 显式把 PROXY_PORT 设成平台要求的端口即可。
const PROXY_PORT = process.env.PROXY_PORT || 8790

const {
  PROXY_PER_INSTALL_DAILY = '',
  PROXY_GLOBAL_DAILY = '',
  PROXY_ALLOW_ORIGIN = '*',
} = process.env

export const quota = createQuota({
  perInstallDaily: Number(PROXY_PER_INSTALL_DAILY) || 30,
  globalDaily: Number(PROXY_GLOBAL_DAILY) || 1500,
})

export const app = express()
// 图片以 data URL 走 JSON 传进来，体积和主服务对齐。
app.use(express.json({ limit: '30mb' }))

// 用户端是桌面 app / 静态站，必然跨域。
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', PROXY_ALLOW_ORIGIN)
  res.set('Access-Control-Allow-Headers', 'Content-Type, X-Install-Id')
  res.set('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

// 免费层会休眠，客户端可先打这里把服务唤醒，再发真正的解析请求。
app.get('/health', (_req, res) => {
  res.json({ ok: true, hasKey: config.hasKey, quota: quota.stats() })
})

// 临时诊断端点：干等 N 秒再返回，**不调模型、不花钱**。
//
// 为什么需要它：线上实测报价表/海报解析在 158s、183s、188s 处连接被断（HTTP 000，无响应），
// 但截断点不固定，不像写死的超时。怀疑托管平台掐的是「连接空闲太久」而不是「请求总时长」
// ——我们的请求 body 几秒发完，之后两三分钟一个字节都不流动。这个端点复现的正是那段沉默，
// 但不烧 token（拿海报撞一次是 2.2 万）。sleep=200 也断 → 坐实空闲说；不断 → 病因在模型那条路上。
//
// **默认关闭**，要显式设 PROXY_DEBUG=1 才启用。调试端点最大的风险是被忘在公网服务上，
// 用环境变量控制意味着删掉那个变量就没了，不用改代码、不用等一次代码评审。
if (process.env.PROXY_DEBUG === '1') {
  app.get('/debug/sleep', async (req, res) => {
    const sec = Math.min(Math.max(Number(req.query.s) || 10, 1), 600)
    const startedAt = Date.now()
    // hb=1 → 每 10 秒吐一个空格。这一位决定了整个架构往哪走：
    // 平台卡的若是「连接空闲太久」，心跳能救，改动小；若卡的是「请求总时长」，心跳无用，只能换平台。
    // 空格是故意选的——JSON.parse 容忍前导空白，所以末尾直接追加真正的 JSON body 就能被正常解析，
    // 不用改 content-type、不用发明新协议。
    // hbkb=N → 每次心跳写 N KB 空格（默认 4KB）。
    // ⚠️ 实测教训：最初每次只写 1 个字节，线上 107 秒内客户端收到 **0 字节**，
    // 一度被读成「心跳无效」。但同一份代码在本地是好的（+10s/+20s/+30s 各收到 1 字节），
    // 说明不是心跳没发，是中间代理有缓冲阈值——攒不满就不转发，10 个字节远远不够。
    // 所以心跳的大小本身是个实验变量，必须能调。
    const heartbeat = req.query.hb === '1'
    const hbChunk = ' '.repeat(Math.min(Math.max(Number(req.query.hbkb) || 4, 1), 64) * 1024)
    let timer = null
    if (heartbeat) {
      res.set('Content-Type', 'application/json')
      res.flushHeaders()
      timer = setInterval(() => res.write(hbChunk), 10_000)
    }
    await new Promise((r) => setTimeout(r, sec * 1000))
    if (timer) clearInterval(timer)
    const payload = { ok: true, requested_sec: sec, heartbeat, actual_ms: Date.now() - startedAt }
    if (heartbeat) res.end(JSON.stringify(payload))
    else res.json(payload)
  })
}

// 唯一的业务端点。kind=table → 报价截图/文本；kind=poster → 官方海报。
app.post('/v1/parse', async (req, res) => {
  const installId = String(req.get('X-Install-Id') || '').slice(0, 64)
  const { kind, images, text, eventContext = '' } = req.body || {}

  if (kind !== 'table' && kind !== 'poster') {
    return res.status(400).json({ error: 'kind 必须是 table 或 poster' })
  }
  const urls = Array.isArray(images) ? images.filter((x) => typeof x === 'string' && x.startsWith('data:')) : []
  if (!urls.length && !(kind === 'table' && text)) {
    return res.status(400).json({ error: '请提供 images(data URL 数组) 或 text' })
  }

  const gate = quota.admit(installId)
  if (!gate.ok) {
    if (gate.retryAfterSec) res.set('Retry-After', String(gate.retryAfterSec))
    return res.status(gate.code === 'no_install_id' ? 400 : 429).json({ error: gate.message, code: gate.code })
  }

  try {
    const parsed = kind === 'poster'
      ? await parsePoster({ imageDataUrls: urls, eventContext, model: config.POSTER_MODEL })
      : await parseListings({ imageDataUrl: urls[0], text, eventContext })
    res.json({ parsed, quota: { used: gate.installUsed, limit: gate.installLimit } })
  } catch (err) {
    // 上游超时/挂了不算用户头上，退还额度。
    quota.refund(installId)
    console.error('[proxy] parse failed:', err.message)
    res.status(502).json({ error: err.message, raw: err.raw })
  }
})

// 被 import 时（测试）不自动监听。
if (import.meta.url === `file://${process.argv[1]}`) {
  app.listen(PROXY_PORT, () => {
    console.log(`[proxy] :${PROXY_PORT}  key=${config.hasKey ? '已配置' : '⚠️ 缺失'}  ${JSON.stringify(quota.stats())}`)
  })
}
