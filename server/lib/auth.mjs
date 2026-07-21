// 单用户口令网关的纯逻辑（可单测，不碰 express）。
// 定位：防路人误入公网隧道地址，不是防定向攻击。真要多用户见 feat-009。
import crypto from 'node:crypto'

export const COOKIE_NAME = 'ta_auth'

// 口令 → cookie 里存的令牌。salt 让同口令在不同部署下令牌不同。
export function tokenFor(passcode, salt = '') {
  return crypto.createHash('sha256').update(String(passcode) + String(salt)).digest('hex')
}

// 定长比较，避免按字节提前返回泄露信息。
export function checkToken(token, expected) {
  if (typeof token !== 'string' || typeof expected !== 'string') return false
  if (token.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
}

// 手写 cookie 解析（项目不引 cookie-parser）。返回 { name: value }。
export function parseCookie(header) {
  const out = {}
  if (!header || typeof header !== 'string') return out
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 1) continue
    const k = part.slice(0, i).trim()
    if (!k) continue
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim())
    } catch {
      out[k] = part.slice(i + 1).trim()
    }
  }
  return out
}

// 登录失败限速：同一 key（IP）每 windowMs 内最多 max 次失败。纯内存，重启即清。
export function createRateLimiter({ max = 5, windowMs = 60_000 } = {}) {
  const hits = new Map() // key -> number[] 时间戳
  return {
    // 记一次失败；返回 true 表示已超限
    fail(key, now = Date.now()) {
      const list = (hits.get(key) || []).filter((t) => now - t < windowMs)
      list.push(now)
      hits.set(key, list)
      return list.length > max
    },
    // 只查不记
    blocked(key, now = Date.now()) {
      const list = (hits.get(key) || []).filter((t) => now - t < windowMs)
      return list.length > max
    },
    reset(key) { hits.delete(key) },
  }
}
