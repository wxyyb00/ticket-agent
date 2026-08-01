// 单模型、单图片执行器；由 run-benchmark.mjs 拉起，避免同一进程缓存环境变量。
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { parseListings, parsePoster } from '../../server/parse.mjs'
const args = process.argv.slice(2)
const arg = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] }
const kind = arg('--kind')
const image = arg('--image')
if (!['table', 'poster'].includes(kind) || !image) throw new Error('用法：run-case --kind table|poster --image <path>')
const mime = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }[extname(image).toLowerCase()]
if (!mime) throw new Error('只支持 jpg/jpeg/png/webp')
const imageDataUrl = 'data:' + mime + ';base64,' + (await readFile(image)).toString('base64')
const started = performance.now()
const parsed = kind === 'table' ? await parseListings({ imageDataUrl }) : await parsePoster({ imageDataUrl })
console.log(JSON.stringify({ kind, elapsed_ms: Math.round(performance.now() - started), parsed }))
