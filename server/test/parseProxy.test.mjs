// 客户端一侧：配了 PARSE_PROXY_URL 就走代理，且不带任何身份信息。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callParseProxy, installId, proxyUrl } from '../lib/parseProxy.mjs'

const origFetch = globalThis.fetch
const origUrl = process.env.PARSE_PROXY_URL

beforeEach(() => { process.env.PARSE_PROXY_URL = 'https://proxy.example.com/' })
afterEach(() => {
  globalThis.fetch = origFetch
  if (origUrl === undefined) delete process.env.PARSE_PROXY_URL
  else process.env.PARSE_PROXY_URL = origUrl
  vi.restoreAllMocks()
})

const mockFetch = (status, body) => {
  const fn = vi.fn().mockResolvedValue({ ok: status < 400, status, text: async () => JSON.stringify(body) })
  globalThis.fetch = fn
  return fn
}

describe('parseProxy 客户端', () => {
  it('proxyUrl 去掉尾斜杠，避免拼出 //v1/parse', () => {
    expect(proxyUrl()).toBe('https://proxy.example.com')
  })

  it('装机 ID 稳定复用，且是匿名 UUID（不含身份信息）', () => {
    const id = installId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(installId()).toBe(id)
  })

  it('把装机 ID 放进 X-Install-Id 头，返回 parsed', async () => {
    const fn = mockFetch(200, { parsed: { listings: [{ section: 'B2' }] } })
    const parsed = await callParseProxy('table', { images: ['data:image/png;base64,AA'] })
    expect(parsed.listings).toEqual([{ section: 'B2' }])
    const [url, opts] = fn.mock.calls[0]
    expect(url).toBe('https://proxy.example.com/v1/parse')
    expect(opts.headers['X-Install-Id']).toBe(installId())
  })

  it('配额 429 的提示原样带给用户（里面写了怎么办）', async () => {
    mockFetch(429, { error: '今日解析次数已达上限（30 次/天）。', code: 'install_quota' })
    await expect(callParseProxy('table', { text: 'x' })).rejects.toThrow('今日解析次数已达上限')
  })

  it('代理返回非预期响应时明确报错，不把 undefined 当结果用', async () => {
    mockFetch(200, { nope: 1 })
    await expect(callParseProxy('table', { text: 'x' })).rejects.toThrow('非预期')
  })

  it('没配 PARSE_PROXY_URL 时不该被调用到', async () => {
    delete process.env.PARSE_PROXY_URL
    expect(proxyUrl()).toBe('')
    await expect(callParseProxy('table', { text: 'x' })).rejects.toThrow('未配置 PARSE_PROXY_URL')
  })
})
