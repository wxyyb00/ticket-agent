// 代理端点的行为测试：起真 express、mock 掉模型调用，绝不打网络。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const parseListings = vi.fn()
const parsePoster = vi.fn()
vi.mock('../parse.mjs', () => ({ parseListings, parsePoster }))

const { app, quota } = await import('../../proxy/index.mjs')

let base
let server
beforeAll(async () => {
  server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  base = `http://127.0.0.1:${server.address().port}`
})
afterAll(() => new Promise((r) => server.close(r)))

const IMG = 'data:image/png;base64,AAAA'
const post = (body, headers = {}) =>
  fetch(`${base}/v1/parse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })

describe('POST /v1/parse', () => {
  it('报价截图 → 调 parseListings，原样返回 parsed', async () => {
    parseListings.mockResolvedValueOnce({ listings: [{ section: 'A1' }], partial: false })
    const resp = await post({ kind: 'table', images: [IMG] }, { 'X-Install-Id': 'inst-table' })
    expect(resp.status).toBe(200)
    const json = await resp.json()
    expect(json.parsed.listings).toEqual([{ section: 'A1' }])
    expect(parseListings).toHaveBeenCalledWith(expect.objectContaining({ imageDataUrl: IMG }))
  })

  it('海报 → 调 parsePoster，多图整批传下去', async () => {
    parsePoster.mockResolvedValueOnce({ price_tiers: [], legend: [] })
    const resp = await post({ kind: 'poster', images: [IMG, IMG] }, { 'X-Install-Id': 'inst-poster' })
    expect(resp.status).toBe(200)
    expect(parsePoster).toHaveBeenCalledWith(expect.objectContaining({ imageDataUrls: [IMG, IMG] }))
  })

  it('缺装机标识 → 400，不调模型', async () => {
    parseListings.mockClear()
    const resp = await post({ kind: 'table', images: [IMG] })
    expect(resp.status).toBe(400)
    expect(parseListings).not.toHaveBeenCalled()
  })

  it('kind 非法 → 400', async () => {
    const resp = await post({ kind: 'video', images: [IMG] }, { 'X-Install-Id': 'x' })
    expect(resp.status).toBe(400)
  })

  it('既没图也没文本 → 400', async () => {
    const resp = await post({ kind: 'table', images: [] }, { 'X-Install-Id': 'x' })
    expect(resp.status).toBe(400)
  })

  it('上游失败 → 502 且退还额度（用户不为模型故障买单）', async () => {
    parseListings.mockRejectedValueOnce(new Error('上游超时（超过 600s 未返回）'))
    const before = quota.stats().globalUsed
    const resp = await post({ kind: 'table', images: [IMG] }, { 'X-Install-Id': 'inst-fail' })
    expect(resp.status).toBe(502)
    expect((await resp.json()).error).toContain('超时')
    expect(quota.stats().globalUsed).toBe(before)
  })

  it('/health 不暴露 Key 本身，只说有没有', async () => {
    const json = await (await fetch(`${base}/health`)).json()
    expect(json.ok).toBe(true)
    expect(typeof json.hasKey).toBe('boolean')
    expect(JSON.stringify(json)).not.toMatch(/sk-/)
  })

  it('跨域预检放行（用户端是桌面 app / 静态站，必然跨域）', async () => {
    const resp = await fetch(`${base}/v1/parse`, { method: 'OPTIONS' })
    expect(resp.status).toBe(204)
    expect(resp.headers.get('access-control-allow-headers')).toContain('X-Install-Id')
  })

  // 调试端点最容易犯的错就是「上线时忘了它开着」。这条锁的是**默认关闭**：
  // 本测试进程没设 PROXY_DEBUG，所以路由压根不该存在。
  it('/debug/sleep 默认不存在，必须显式 PROXY_DEBUG=1 才启用', async () => {
    expect(process.env.PROXY_DEBUG).not.toBe('1')
    const resp = await fetch(`${base}/debug/sleep?s=1`)
    expect(resp.status).toBe(404)
  })
})
