// 正式执行器（本文件不会自行运行）。所有模型都复用产品现有 parse 提示词与 JSON 契约。
// 用法：node run-benchmark.mjs --kind poster --image samples/pondphuwin-poster.jpg --models bailian/qwen-vl-max,kimi/kimi-k2.6 --output results/run.json
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
const args = process.argv.slice(2)
const arg = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] }
const kind = arg('--kind'), image = arg('--image'), output = arg('--output')
const models = (arg('--models') || '').split(',').map(x => x.trim()).filter(Boolean)
const timeoutMs = arg('--timeout-ms') ? Number(arg('--timeout-ms')) : null
if (!['table', 'poster'].includes(kind) || !image || !output || !models.length) throw new Error('参数不足：--kind --image --models --output')
const one = model => new Promise(resolveResult => {
  const child = spawn(process.execPath, ['run-case.mjs', '--kind', kind, '--image', image], { cwd: import.meta.dirname, env: { ...process.env, DOTENV_CONFIG_PATH: import.meta.dirname + '/../../.env', PARSE_MODEL: model, POSTER_MODEL: model } })
  let stdout = '', stderr = '', timedOut = false
  const timer = timeoutMs ? setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs) : null
  child.stdout.on('data', x => { stdout += x })
  child.stderr.on('data', x => { stderr += x })
  child.on('close', code => {
    clearTimeout(timer)
    if (timedOut) return resolveResult({ model, ok: false, timeout: true, elapsed_ms: timeoutMs, error: '上游响应超时' })
    try { resolveResult({ model, ok: code === 0, ...JSON.parse(stdout) }) } catch { resolveResult({ model, ok: false, error: stderr || stdout || '无输出' }) }
  })
})
const results = []
for (const model of models) results.push(await one(model))
await mkdir(dirname(resolve(output)), { recursive: true })
await writeFile(output, JSON.stringify({ generated_at: new Date().toISOString(), kind, image, results }, null, 2) + '\n')
console.table(results.map(x => ({ model: x.model, ok: x.ok, elapsed_ms: x.elapsed_ms, error: x.error || '' })))
