// 用法：node probe-one.mjs kimi/kimi-k2.6。只发文本，不读图片。
import { chat } from '../../server/llm.mjs'
const model = process.argv[2]
if (!model) throw new Error('需要模型名，例如 kimi/kimi-k2.6')
const started = performance.now()
try {
  const response = await chat({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with exactly: OK' }] })
  console.log(JSON.stringify({ model, ok: Boolean(response?.choices?.[0]?.message), elapsed_ms: Math.round(performance.now() - started), usage: response?.usage ?? null }))
} catch (error) {
  console.log(JSON.stringify({ model, ok: false, elapsed_ms: Math.round(performance.now() - started), error: error.message.slice(0, 300) }))
}
