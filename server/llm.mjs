// LLM 上游调用（沿用 trip agent 的厂商无关转发思路）。
// model 带 `bailian/` 前缀 → 路由到百炼（前缀剥掉再转发）；否则走默认上游。
// Key 只留服务端，永不下发浏览器。
import 'dotenv/config'

const {
  BAILIAN_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  BAILIAN_API_KEY = '',
  LLM_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  LLM_API_KEY = '',
  LLM_MODEL = 'bailian/qwen-vl-max',
  PARSE_MODEL = 'bailian/qwen-vl-max',
  POSTER_MODEL = '',   // 海报解析模型；空则回落 PARSE_MODEL。海报判色难，可单独换更强的视觉模型试
  PARSE_MAX_TOKENS = '',  // 解析输出上限；大表(几十行)不设会被上游默认值截断 → JSON 断在数组中途
} = process.env

const PROVIDERS = {
  bailian: { baseUrl: BAILIAN_BASE_URL, apiKey: BAILIAN_API_KEY, keyEnv: 'BAILIAN_API_KEY' },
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
  // ⚠️ 实测 qwen-vl-max / qwen3-vl-plus 输出**硬上限约 2048 token**(≈19 行密表)，
  // 设更大会被上游 clamp、不生效。所以这个值只防「上游默认更低」的边界，救不了 30+ 行的大表——
  // 那种要靠拆图(见 salvageJson 的 partial 兜底 + 前端「可能没读全」提示)。
  PARSE_MAX_TOKENS: Number(PARSE_MAX_TOKENS) || 4000,
  hasKey: Boolean(BAILIAN_API_KEY || LLM_API_KEY),
}

// 非流式 chat completion。返回上游解析后的 JSON；失败抛错。
export async function chat({ model, messages, temperature = 0, response_format, ...rest }) {
  const up = resolveUpstream(model)
  if (!up.apiKey || !up.baseUrl) {
    const which = up.isDefault ? 'LLM_API_KEY' : up.keyEnv
    throw new Error(`未配置 ${which}，请在 .env 填写后重启 server。`)
  }
  const body = { model: up.model, messages, temperature, ...rest }
  if (response_format) body.response_format = response_format

  const resp = await fetch(`${up.baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${up.apiKey}` },
    body: JSON.stringify(body),
  })
  const text = await resp.text()
  if (!resp.ok) throw new Error(`上游 ${resp.status}: ${text.slice(0, 500)}`)
  return JSON.parse(text)
}
