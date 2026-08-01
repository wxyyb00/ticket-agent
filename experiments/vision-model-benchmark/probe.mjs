// 仅验证 API 与指定模型是否可用：不读图片，不写数据库。
import { chat } from '../../server/llm.mjs'

const candidates = ['bailian/qwen-vl-max', 'kimi/kimi-k2.6', 'glm/glm-4.6v', 'ark/ep-你的方舟视觉接入点ID']
for (const model of candidates) {
  const started = performance.now()
  try {
    const response = await chat({ model, max_tokens: 8, messages: [{ role: 'user', content: 'Reply with exactly: OK' }] })
    console.log(JSON.stringify({ model, ok: Boolean(response?.choices?.[0]?.message), elapsed_ms: Math.round(performance.now() - started), usage: response?.usage ?? null }))
  } catch (error) {
    console.log(JSON.stringify({ model, ok: false, elapsed_ms: Math.round(performance.now() - started), error: error.message.slice(0, 300) }))
  }
}
