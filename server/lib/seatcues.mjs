// 从黄牛备注里读「位置线索」。纯函数，可单测。
//
// 为什么要有这个：备注是黄牛唯一会写位置好坏的地方（「贴小舞台」「反贴」「柱子挡」），
// 而这些词直接决定值不值这个价。之前 note 只是展示用，完全没参与排序。
//
// 只有备注**明确写了「反贴」**才反转排号方向；没写就是常规朝向（排号越小越靠近舞台）。
//
// ⚠️ **反贴**是最要紧的一条：该区朝向是反的 → **排号越大反而离舞台越近**。
// 不识别它就贸然做「前排优先」，会把反贴区最差的位置顶到榜首 —— 比不排序还糟。
// 但这只是**惯例、不是铁律**（用户原话「很有可能」），所以：
//   1. 只反转排序方向，绝不改写 row 原文；
//   2. 必须在榜单里**显式标出来**（`labels`），让用户一眼能否决。

import { parseRowRange } from './normalize.mjs'

// 词表按「位置越好」从高到低排，命中第一条即取该分。
// ⚠️ 顺序是维护者按实际观演体验定的：**皇帝位 > 正对 > 贴台 > 贴小舞台**。
// 别想当然把「贴小舞台」排高——小舞台/延伸台是次舞台，贴它不如正对主舞台。
const STAGE_CUES = [
  { re: /(皇帝位|正中|死正中)/, score: 5, label: '皇帝位' },
  { re: /(正对|正面|面向舞台)/, score: 4, label: '正对舞台' },
  { re: /(贴台|贴舞台|挨着舞台|靠舞台)/, score: 3, label: '贴舞台' },
  { re: /(贴小舞台|贴延伸台|贴[TtＴ]台|小舞台)/, score: 2, label: '贴小舞台' },
  { re: /(内场前区|前区)/, score: 1, label: '前区' },
]

// 减分项：这些直接影响观感，不该被「便宜」掩盖
const PENALTY_CUES = [
  { re: /(柱子|立柱|被挡|遮挡|视线受阻|看不到|盲区)/, score: -4, label: '⚠️ 有遮挡' },
  { re: /(最后一排|末排|顶排|山顶)/, score: -2, label: '偏后' },
  { re: /(侧面|侧对|斜对)/, score: -1, label: '侧向' },
]

// 反贴：排号方向反转
const REVERSED_RE = /(反贴|反向贴|倒贴|背向|反着贴)/

export function readSeatCues(note) {
  const s = String(note ?? '')
  if (!s.trim()) return { stageScore: 0, rowReversed: false, labels: [] }

  const labels = []
  let stageScore = 0

  const hit = STAGE_CUES.find((c) => c.re.test(s))
  if (hit) { stageScore += hit.score; labels.push(hit.label) }

  for (const p of PENALTY_CUES) {
    if (p.re.test(s)) { stageScore += p.score; labels.push(p.label) }
  }

  const rowReversed = REVERSED_RE.test(s)
  if (rowReversed) labels.push('反贴（排号大=离舞台近）')

  return { stageScore, rowReversed, labels }
}

// 用于排序的「排名次」：越小越靠近舞台。
//
// ⚠️ 「前N排随机」按**最坏情况**（可能拿到第 N 排）算，不是按 row_rank（=1）：
// 真实数据里「第一排随机 / 前三排随机 / 前五排随机」的 row_rank 全是 1，
// 只看它的话前排优先根本分不出好坏 —— 而且等于替黄牛向用户承诺了第一排。
// 宁可保守：能保证第一排的自然排在「可能第五排」的前面。
//
// reversed=true 时取负 —— 这样**不需要知道该区总排数**就能把大排号排到前面。
// ⚠️ 但**只有「贴舞台优先」模式才传 reversed**（维护者定）：
//   - 前排优先 = 用户就是要**排号靠前**，按数字大小排，不猜朝向；
//   - 贴舞台优先 = 用户要的是**离舞台近**，这时「反贴」才有意义。
//   反贴标签在两种模式下都照常显示，用户自己判断。
// 读不出排号的返回 null，由调用方决定怎么摆（现为沉底）。
export function rowRankOf(listing, { reversed = false } = {}) {
  const { row_to } = parseRowRange(listing?.row_label)
  const rank = row_to ?? listing?.row_rank
  if (rank == null) return null
  return reversed && readSeatCues(listing?.note).rowReversed ? -rank : rank
}

