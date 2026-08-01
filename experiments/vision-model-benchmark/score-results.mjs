// 比较人工确认的区→原价集合与模型输出；不调用模型。
import { readFile } from 'node:fs/promises'
import { splitSections, normalizeSection } from '../../server/lib/normalize.mjs'
const [resultPath, truthPath, caseId] = process.argv.slice(2)
if (!resultPath || !truthPath || !caseId) throw new Error('用法：score-results <result.json> <groundtruth.local.json> <case-id>')
const result = JSON.parse(await readFile(resultPath, 'utf8'))
const truth = JSON.parse(await readFile(truthPath, 'utf8')).cases.find(x => x.id === caseId)
if (!truth) throw new Error('找不到 ground truth case: ' + caseId)
const key = (section, price) => normalizeSection(section) + '|' + Number(price)
const expected = new Set(truth.expected.price_tiers.map(x => key(x.section, x.face_price)))
const scoreOne = item => {
  const tiers = item.parsed?.price_tiers || []
  const actual = new Set()
  for (const tier of tiers) for (const section of splitSections(tier.section)) {
    if (section && tier.face_price != null) actual.add(key(section, tier.face_price))
  }
  const hit = [...actual].filter(x => expected.has(x))
  const missing = [...expected].filter(x => !actual.has(x))
  const extra = [...actual].filter(x => !expected.has(x))
  return { model: item.model, ok: item.ok, elapsed_ms: item.elapsed_ms, expected: expected.size, predicted: actual.size, exact_hits: hit.length, recall: expected.size ? Number((hit.length / expected.size).toFixed(4)) : null, precision: actual.size ? Number((hit.length / actual.size).toFixed(4)) : null, missing: missing.length, extra: extra.length, usage: item.parsed?.usage ?? null }
}
console.log(JSON.stringify(result.results.map(scoreOne), null, 2))
