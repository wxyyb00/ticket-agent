// 解析代理的**客户端**一侧（跑在用户本机的 server 里）。
//
// 配了 PARSE_PROXY_URL 就把「调模型」这一步外包给托管代理 → 用户不需要自己的百炼 Key。
// 没配就保持原样直连百炼（维护者本机、以及自备 Key 的用户走这条）。
//
// 只外包「调模型」这一步：归一化、sanity 检查、入库仍在本机做，
// 所以**报价表数据不会离开用户电脑**（离开的只有那张图和模型返回的 JSON）。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data')

export function proxyUrl() {
  return (process.env.PARSE_PROXY_URL || '').replace(/\/$/, '')
}

// 每台机器一个**匿名**随机 ID，只用于代理侧的每日配额计数；不含任何身份信息。
let cachedInstallId = null
export function installId() {
  if (cachedInstallId) return cachedInstallId
  const file = path.join(DATA_DIR, 'install-id')
  try {
    cachedInstallId = fs.readFileSync(file, 'utf8').trim()
    if (cachedInstallId) return cachedInstallId
  } catch { /* 首次运行，往下生成 */ }
  cachedInstallId = crypto.randomUUID()
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(file, cachedInstallId)
  } catch { /* 只读环境写不了就每次新生成，配额会偏松，不致命 */ }
  return cachedInstallId
}

// 调代理。成功返回 parsed（与本地 parseListings/parsePoster 同形状）；失败抛错。
export async function callParseProxy(kind, { images = [], text, eventContext = '' } = {}) {
  const base = proxyUrl()
  if (!base) throw new Error('未配置 PARSE_PROXY_URL')

  const resp = await fetch(`${base}/v1/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Install-Id': installId() },
    body: JSON.stringify({ kind, images, text, eventContext }),
    // 代理那端本身还有 LLM_TIMEOUT_MS，这里给足余量别提前掐断（同 llm.mjs 的教训）。
    signal: AbortSignal.timeout(Number(process.env.PARSE_PROXY_TIMEOUT_MS) || 660_000),
  })

  const body = await resp.text()
  let json = null
  try { json = JSON.parse(body) } catch { /* 下面按原文报错 */ }

  if (!resp.ok) {
    // 配额类错误原样带给用户看（提示里已写清怎么办），其余归为代理故障。
    const err = new Error(json?.error || `解析代理 ${resp.status}: ${body.slice(0, 300)}`)
    err.raw = json?.raw
    err.code = json?.code
    throw err
  }
  if (!json?.parsed) throw new Error('解析代理返回了非预期的响应')
  return json.parsed
}
