// 接线回归：配了 PARSE_PROXY_URL 后，parse.mjs 必须走代理、**不再直连百炼**。
// 这条挂了意味着用户端会拿自己没有的 Key 去调模型（或把 Key 需求塞回给用户）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const chat = vi.fn()
vi.mock('../llm.mjs', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, chat, config: { ...real.config, PARSE_MODEL: 'bailian/x', POSTER_MODEL: 'bailian/x' } }
})

const { parseListings, parsePoster } = await import('../parse.mjs')

const origFetch = globalThis.fetch
const origUrl = process.env.PARSE_PROXY_URL
const IMG = 'data:image/png;base64,AA'

beforeEach(() => { chat.mockReset() })
afterEach(() => {
  globalThis.fetch = origFetch
  if (origUrl === undefined) delete process.env.PARSE_PROXY_URL
  else process.env.PARSE_PROXY_URL = origUrl
})

const mockProxy = (parsed) => {
  const fn = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ parsed }) })
  globalThis.fetch = fn
  return fn
}

describe('代理模式下的解析路由', () => {
  it('报价截图走代理，chat 一次都不该被调', async () => {
    process.env.PARSE_PROXY_URL = 'https://proxy.example.com'
    const fn = mockProxy({ listings: [{ section: 'A1' }], partial: false })
    const out = await parseListings({ imageDataUrl: IMG })
    expect(out.listings).toEqual([{ section: 'A1' }])
    expect(chat).not.toHaveBeenCalled()
    expect(JSON.parse(fn.mock.calls[0][1].body).kind).toBe('table')
  })

  it('海报走代理，多图整批带上', async () => {
    process.env.PARSE_PROXY_URL = 'https://proxy.example.com'
    const fn = mockProxy({ price_tiers: [], legend: [] })
    await parsePoster({ imageDataUrls: [IMG, IMG] })
    expect(chat).not.toHaveBeenCalled()
    const body = JSON.parse(fn.mock.calls[0][1].body)
    expect(body.kind).toBe('poster')
    expect(body.images).toHaveLength(2)
  })

  it('没配代理时保持原样直连（维护者本机 / 自备 Key 的用户）', async () => {
    delete process.env.PARSE_PROXY_URL
    chat.mockResolvedValueOnce({ choices: [{ message: { content: '{"listings":[]}' } }] })
    globalThis.fetch = vi.fn(() => { throw new Error('不该发 HTTP 请求') })
    const out = await parseListings({ imageDataUrl: IMG })
    expect(chat).toHaveBeenCalledTimes(1)
    expect(out.listings).toEqual([])
  })
})
