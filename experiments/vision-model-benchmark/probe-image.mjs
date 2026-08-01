import { chat } from '../../server/llm.mjs'
const model = process.argv[2]
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9nAAAAABJRU5ErkJggg=='
const started = performance.now()
try {
  const response = await chat({ model, max_tokens: 16, messages: [{ role: 'user', content: [{ type: 'text', text: 'This is a vision input. Reply exactly: IMAGE_OK' }, { type: 'image_url', image_url: { url: image } }] }] })
  console.log(JSON.stringify({ model, ok: Boolean(response?.choices?.[0]?.message), elapsed_ms: Math.round(performance.now() - started), usage: response?.usage ?? null }))
} catch (error) { console.log(JSON.stringify({ model, ok: false, elapsed_ms: Math.round(performance.now() - started), error: error.message.slice(0, 500) })) }
