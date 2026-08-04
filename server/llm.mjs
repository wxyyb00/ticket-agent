// LLM 上游调用（沿用 trip agent 的厂商无关转发思路）。
// model 带厂商前缀（如 ailian/）→ 路由到相应 OpenAI 兼容上游（前缀剥掉再转发）；否则走默认上游。
// Key 只留服务端，永不下发浏览器。
import 'dotenv/config'
import { Agent, fetch as undiciFetch } from 'undici'

const {
  BAILIAN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  BAILIAN_API_KEY = '',
  KIMI_BASE_URL = 'https://api.moonshot.ai/v1',
  KIMI_API_KEY = '',
  GLM_BASE_URL = 'https://open.bigmodel.cn/api/paas/v4',
  GLM_API_KEY = '',
  ARK_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3',
  ARK_API_KEY = '',
  LLM_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  LLM_API_KEY = '',
  LLM_MODEL = 'bailian/qwen-vl-max',
  PARSE_MODEL = 'bailian/qwen-vl-max',
  POSTER_MODEL = '',   // 海报解析模型；空则回落 PARSE_MODEL。海报判色难，可单独换更强的视觉模型试
  POSTER_MAX_TOKENS = "", // 海报区→价映射可很长；显式给足输出空间，避免上游默认过低
  PARSE_MAX_TOKENS = '',  // 解析输出上限；大表(几十行)不设会被上游默认值截断 → JSON 断在数组中途
  LLM_TIMEOUT_MS = '',    // 单次上游调用的总超时；见下方 dispatcher 注释
} = process.env

const PROVIDERS = {
  bailian: { baseUrl: BAILIAN_BASE_URL, apiKey: BAILIAN_API_KEY, keyEnv: 'BAILIAN_API_KEY', supportsHighResolutionImages: true },
  kimi: { baseUrl: KIMI_BASE_URL, apiKey: KIMI_API_KEY, keyEnv: 'KIMI_API_KEY', temperature: 1 },
  glm: { baseUrl: GLM_BASE_URL, apiKey: GLM_API_KEY, keyEnv: 'GLM_API_KEY' },
  ark: { baseUrl: ARK_BASE_URL, apiKey: ARK_API_KEY, keyEnv: 'ARK_API_KEY' },
}

export function resolveUpstream(model) {
  const m = String(model || LLM_MODEL)
  const i = m.indexOf('/')
  const hit = i > 0 ? PROVIDERS[m.slice(0, i)] : null
  if (!hit) return { baseUrl: LLM_BASE_URL, apiKey: LLM_API_KEY, model: m, isDefault: true, keyEnv: 'LLM_API_KEY' }
  return { ...hit, model: m.slice(i + 1), isDefault: false }
}

export const config = {
  LLM_MODEL, PARSE_MODEL, POSTER_MODEL: POSTER_MODEL || PARSE_MODEL,
  // ⚠️ 2026-08-01 更正：早前记的「qwen 输出硬上限约 2048、设更大会被 clamp」**已被实测证伪**。
  // 一张 102 行的密表：上限 4000 时 qwen-vl-max 只读到 36 行、qwen3-vl-flash 29 行、豆包 35 行（全 partial）；
  // 把上限抬到 16000 后 → qwen3-vl-flash **102/102**(184s)、豆包 102/102(401s)、qwen-vl-max 101/102(318s)。
  // 也就是说长表截断的根因一直是**这个默认值太小**，不是模型能力。默认值别再往回调。
  PARSE_MAX_TOKENS: Number(PARSE_MAX_TOKENS) || 16000,
  POSTER_MAX_TOKENS: Number(POSTER_MAX_TOKENS) || 16000,
  LLM_TIMEOUT_MS: Number(LLM_TIMEOUT_MS) || 600_000,
  hasKey: Boolean(BAILIAN_API_KEY || KIMI_API_KEY || GLM_API_KEY || ARK_API_KEY || LLM_API_KEY),
}

// ⚠️ 视觉解析是**非流式长请求**：响应头要等模型整段生成完才回来，海报/大表动辄 1–5 分钟，
// 推理型模型(kimi-k2.6 / 豆包 ep-*)更久。Node 内置 fetch 的 undici 默认 headersTimeout=300s，
// 于是请求还在正常生成就被客户端掐断 → `UND_ERR_HEADERS_TIMEOUT`。
// 实测:feat-022 的模型对比里 kimi/ark 12 次全死在这条线上,被误读成「模型解析失败」。
// 这里关掉 undici 自己的两个超时,改用一个**显式、可 env 调**的总超时(AbortSignal)，
// 免得无上限地挂住。别改回内置 fetch——内置 fetch 无法配置这两个值。
const dispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 })

// 把底层网络异常翻译成人能看懂的原因（超时 vs 断网），供 chat() 抛出。
export function describeFetchError(err, timeoutMs) {
  const code = err?.code || err?.cause?.code
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return `上游超时（超过 ${Math.round(timeoutMs / 1000)}s 未返回）。图很大或模型很慢时可调大 .env 的 LLM_TIMEOUT_MS。`
  }
  return `上游请求失败：${err?.message || String(err)}`
}

// 非流式 chat completion。返回上游解析后的 JSON；失败抛错。
export async function chat({ model, messages, temperature = 0, response_format, vl_high_resolution_images, ...rest }) {
  const up = resolveUpstream(model)
  if (!up.apiKey || !up.baseUrl) {
    const which = up.isDefault ? 'LLM_API_KEY' : up.keyEnv
    throw new Error(`未配置 ${which}，请在 .env 填写后重启 server。`)
  }
  const body = { model: up.model, messages, temperature: up.temperature ?? temperature, ...rest }
  // 百炼私有参数不可透传到 Kimi/GLM/方舟，避免非兼容上游卡在请求解析阶段。
  if (vl_high_resolution_images && up.supportsHighResolutionImages) body.vl_high_resolution_images = true
  if (response_format) body.response_format = response_format

  const startedAt = performance.now()
  let resp
  try {
    resp = await undiciFetch(`${up.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${up.apiKey}` },
      body: JSON.stringify(body),
      dispatcher,
      signal: AbortSignal.timeout(config.LLM_TIMEOUT_MS),
    })
  } catch (err) {
    throw new Error(describeFetchError(err, config.LLM_TIMEOUT_MS))
  }
  const text = await resp.text()
  if (!resp.ok) throw new Error(`上游 ${resp.status}: ${text.slice(0, 500)}`)
  const json = JSON.parse(text)
  // 用量日志。方舟/百炼的「推理限额」都按 token 计，撞上就自动停服且 2 小时内改不回来，
  // 所以额度得按实测定，不能靠拍脑袋。每次调用一行，**只记数字不记正文**（正文含用户报价数据）。
  const u = json?.usage
  if (u) console.log(`[llm] ${model} in=${u.prompt_tokens ?? '?'} out=${u.completion_tokens ?? '?'} total=${u.total_tokens ?? '?'} ${Math.round(performance.now() - startedAt)}ms`)
  return json
}
