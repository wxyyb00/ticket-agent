import { describe, expect, it } from 'vitest'
import { config, describeFetchError, resolveUpstream } from '../llm.mjs'

describe('resolveUpstream direct vision providers', () => {
  it.each([
    ['bailian/qwen-vl-max', 'BAILIAN_API_KEY', 'qwen-vl-max'],
    ['kimi/kimi-k2.6', 'KIMI_API_KEY', 'kimi-k2.6'],
    ['glm/glm-4.6v', 'GLM_API_KEY', 'glm-4.6v'],
    ['ark/ep-你的方舟视觉接入点ID', 'ARK_API_KEY', 'ep-你的方舟视觉接入点ID'],
  ])('%s uses its provider key', (model, keyEnv, upstreamModel) => {
    const upstream = resolveUpstream(model)
    expect(upstream.isDefault).toBe(false)
    expect(upstream.keyEnv).toBe(keyEnv)
    expect(upstream.model).toBe(upstreamModel)
  })
})

describe('长请求超时', () => {
  // 回归 feat-022:内置 fetch 的 undici 默认 headersTimeout=300s,把还在正常生成的
  // 海报请求掐断成 UND_ERR_HEADERS_TIMEOUT,被误读成「模型解析失败」。
  it('总超时默认 10 分钟，远大于 undici 内置的 300s', () => {
    expect(config.LLM_TIMEOUT_MS).toBeGreaterThan(300_000)
  })

  it.each([
    ['headers 超时', Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })],
    ['body 超时', Object.assign(new Error('fetch failed'), { cause: { code: 'UND_ERR_BODY_TIMEOUT' } })],
    ['AbortSignal 超时', Object.assign(new Error('timed out'), { name: 'TimeoutError' })],
  ])('%s 翻译成「上游超时」并提示可调 LLM_TIMEOUT_MS', (_label, err) => {
    const msg = describeFetchError(err, 600_000)
    expect(msg).toContain('上游超时')
    expect(msg).toContain('600s')
    expect(msg).toContain('LLM_TIMEOUT_MS')
  })

  it('非超时错误保留原始信息，不误报成超时', () => {
    const msg = describeFetchError(Object.assign(new Error('getaddrinfo ENOTFOUND'), { cause: { code: 'ENOTFOUND' } }), 600_000)
    expect(msg).toContain('ENOTFOUND')
    expect(msg).not.toContain('上游超时')
  })
})
