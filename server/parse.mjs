// 解析器：把一张截图或一段文本，交给 Qwen-VL 抽成结构化挂单数组。
// **溯源是硬要求**：每一行都必须带回它依据的逐字原文 source_excerpt（溯源靠它高亮）。
// ⚠️ 报价行**不再要 source_bbox**：qwen-vl 输出有 ~2048 token 硬顶，密表(30+行)会在这个顶上被
//    截断成半张；实测「紧凑 JSON + 去掉 always-null 的 bbox」把同一张表从 19 行救到 31 行且不再截断。
//    海报解析(POSTER_SYSTEM)行少、仍保留 source_excerpt 溯源；bbox 本就因 qwen 定位不准早已弃用。
import { chat, config } from './llm.mjs'
import { sanitizeListingFacePrice } from './lib/normalize.mjs'
import { callParseProxy, proxyUrl } from './lib/parseProxy.mjs'

// qwen-vl 是否支持 response_format=json_object 未知；首次因它报错就关掉，避免每张图都白试一次。
let jsonModeSupported = true

const SYSTEM = `你是演唱会黄牛/代理票务表格的解析器。用户会给你一张报价截图或一段文本。
这类表格常见列：序号、日期、区域(分区代码如 A2/B2/SM/R)、排数(或"行"，常是字母如 AH/BG/B)、
座位号(可能被打码如 1X/X)、张数、票面(或票价，票面原价)、备注(贴台/皇帝位/连坐/反贴/第一排等)、
售价(或金额/价格)。**售价一律是人民币 CNY**；票面是当地币种(如泰铢)。
请把**每一个真实座位报价行**抽取成结构化数据。严格只输出 JSON，不要解释、不要 markdown 代码块。
**输出长度有限，务必省字**：只输出**紧凑单行 JSON**——不要任何缩进、换行或多余空格；这样同样的长度能塞下更多行。
宁可挤也要把**每一行都输出全**，绝不因为长而漏行、或写到一半停下。

输出格式：
{
  "doc_type": "这张图/这段文本到底是什么。只能填以下之一：ticket_table（黄牛/代理的座位报价表）| poster（官方购票海报/票档图，画的是座位图和票价，不是逐座位报价）| other（跟演唱会票务无关，如聊天记录、风景照、菜单、表情包等）",
  "artist_hint": "图上/文本中若出现艺人/团体/巡演名（标题、水印、群名、开头几行里），原样返回，如 'TXT'、'PLAVE'；看不出填 null。**不要猜**，只回你真的看到的",
  "seller_label": "表格标题/群名/昵称，如 'PPW曼谷'，没有则 null",
  "header_color": "表头/标题栏的主色，如 '粉色'、'蓝色'、'橙色'（同名不同色是不同的表，帮用户区分），看不出填 null",
  "quote_date": "若图上/文本里（角落/标题/水印/开头）写了这批报价的日期，原样返回如 '8.15' 或 '2026.8.15'；没有则 null。注意这是**报价日期**，不是演出日期(show_date)",
  "listings": [
    {
      "show_date": "该行日期，原样如 '8.21' 或 '8月21日'，没有则 null",
      "section": "区域/分区代码，如 'A2'、'SM'、'R'，没有则 null",
      "row": "排/行的原始写法，如 'AH'、'B'、'前5排'，没有则 null",
      "seat_no": "座位号原样（含打码），如 '1X'；若另有一列单独给出掩码位的取值范围，合并写成 '1X(7-9)'；没有则 null",
      "quantity": "张数/连坐数，纯数字，如 2；没有则 null",
      "face_price": "票面/票价原价数字，如 7900；没有则 null",
      "price": "售价/金额/价格数字（人民币），如 12500；'sold'/'已出' 则填 null",
      "status": "available（在售）| sold（已售/已出/售罄）",
      "note": "备注原文，如 '贴台'、'第一排皇帝位'、'连坐'，没有则 null",
      "source_excerpt": "【必填】你据此判断这一行的**逐字原文**（把该行关键字段连起来），如 '8.21 A2 AH 1X 18000'。必须能在原图/原文中找到。"
    }
  ]
}

规则：
- 顶层必须额外返回 city_hint 和 venue_hint：只抄**图中/文本中**明确出现的演出城市、场馆原文；
  看不出就填 null。不要从用户提供的“本场演唱会背景”复制或猜测，这两个字段专门用于传错图/传错场次校验。
  ⚠️ 粘贴的文本同样要填这三个 hint（artist_hint / city_hint / venue_hint）——
  用户可能把 A 团的报价粘进了 B 团的场次，这三个字段是唯一的拦截依据。
- **只抽真实数据行**。跳过标题行、表头行、以及"日期分界线/8月22日"这类分隔行、底部说明("售出不退换"等)。
- 一行一条，逐行抽全，不遗漏、不编造。
- source_excerpt 必须是原文真实存在的片段，供用户溯源核对，绝不能杜撰。
- 注意有些黄牛表会把楼层写在“区域”列（如 1F/2F/FLOOR），把真正的区域和排写在“位置”列（如 C2区1排）。此时 section 必须填真正区域 C2，row 填 1排；不要把 1F 当成 section。
- **按语义填字段，不要照搬列的排布**。不同黄牛的列名千奇百怪，判断依据是**内容形态**而不是列标题：
  · section = 能在座位图上定位到一个区块的代号（A2 / SM / F7 / 101 / 라 …）。
    **不含**“区/区域/区域号”这类说明词，**更不含**排号和座位号。
  · row = 排（多带“排/列/Row/R”，也可能是纯字母排如 AH）。
  · seat_no = 座位号（多带“号/座/Seat”，或带掩码如 1X、12*）。
- **⚠️ 区、排、座位挤在同一列时（列名可能叫「虚拟位置」「位置」「座位信息」…）：
  不要自己拆，把该单元格的原文【整段照抄】进 section，row 留 null。**
  后端有确定性规则会拆，比你猜边界准。实测你拆会丢掉区名（如把「라 区域 1 排 1X」拆成
  section=「区域1」，韩文区名 라 整个丢了）——照抄反而不会错。
  ⚠️ **即使位置列被你照抄进了 section，只要另有一列给出座位号的取值范围
  （「0-3」「(7-9)」这类纯数字范围），仍然要把它填进 seat_no** —— 后端会把它和照抄串里的
  掩码（X / 1X）合并成完整座位号。❌ 绝不要把这种范围当成排号或张数。
- **不要输出 source_bbox 字段**：图片表格逐行定位本就不准，省掉它把输出长度让给多放几行（溯源靠 source_excerpt 高亮即可）。
- 数字只保留数值，去掉货币符号/逗号。
- **只有一个金额列/一个可见金额时，它是人民币售价 price，face_price 必须填 null**。
  只有表头或该行明确写了独立的「原价/票面/面值/face price」列或标签，才能填写 face_price。
  绝不能把同一个可见金额复制到 price 和 face_price 两个字段里。
- 若「区域/分区」单元格明确写着 **N/A、NA、随机、任意区或 RANDOM**，这不是缺失：
  它表示在该行 face_price 对应的票面档内随机分区。请把原标记原样填进 section（不要改成 null，也不要猜具体区）；
  后端会按票面档关联所有候选区。
- **doc_type 不是 ticket_table 时，listings 必须返回空数组 []**，不要硬凑。判断错了让用户传错图入库，
  比少抽几行严重得多。`

// 从**截断**的对象串里救回 listings/price_tiers 数组中「已完整闭合」的元素。
// objStr 从首个 '{' 开始。只保留到最后一个完整对象，丢掉尾部半截的那条，再补 ']}' 闭合。
// 两个 prompt 里目标数组都是**最后一个**顶层字段，所以补 ']}' 即可关掉数组和整个对象。
// 一条完整元素都没有 → 返回 null（交由上层重试），不返回空数组假装成功。
function salvageArray(objStr) {
  const key = /"listings"\s*:/.test(objStr) ? 'listings'
    : /"price_tiers"\s*:/.test(objStr) ? 'price_tiers' : null
  if (!key) return null
  const arrStart = objStr.indexOf('[', objStr.indexOf(`"${key}"`))
  if (arrStart === -1) return null

  let depth = 0            // arrStart 的 '[' 记为深度 1
  let inStr = false, esc = false
  let lastGood = -1        // 数组内最后一个完整元素结束('}' 或元素间 ',' 前一位)的下标
  for (let i = arrStart; i < objStr.length; i++) {
    const c = objStr[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') {
      depth--
      if (depth === 1 && c === '}') lastGood = i     // 一个元素对象刚闭合，数组仍开着
      else if (depth === 0) { lastGood = i - 1; break } // 数组正常闭合（理论到不了这）
    } else if (c === ',' && depth === 1) lastGood = i - 1  // 元素间逗号 → 前一元素完整
  }
  if (lastGood === -1) return null
  const rebuilt = objStr.slice(0, lastGood + 1).replace(/,\s*$/, '') + ']}'
  try { return JSON.parse(rebuilt) } catch { return null }
}

// 从模型回复里稳健地取出 JSON。返回 { value, partial }：
//  value=解析出的对象(失败为 null)；partial=true 表示是从**截断**输出里救回的、可能不全。
// 依次尝试：直解 → 去尾逗号再解 → 截断救援(只保留完整元素)。
function salvageJson(text) {
  if (!text) return { value: null, partial: false }
  let t = text.trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('{')
  if (start === -1) return { value: null, partial: false }
  const end = t.lastIndexOf('}')
  if (end > start) {
    const slice = t.slice(start, end + 1)
    try { return { value: JSON.parse(slice), partial: false } } catch { /* 往下 */ }
    // 去掉尾逗号(`,]` / `,}`)再试
    try { return { value: JSON.parse(slice.replace(/,(\s*[}\]])/g, '$1')), partial: false } } catch { /* 往下 */ }
  }
  const salvaged = salvageArray(t.slice(start))
  return salvaged ? { value: salvaged, partial: true } : { value: null, partial: false }
}

// 兼容旧签名：返回对象或 null（现存 extractJson 单测依赖这个）。
function extractJson(text) { return salvageJson(text).value }

function finalizeParsedListings(value, partial = false) {
  return {
    doc_type: value.doc_type ?? null,
    artist_hint: value.artist_hint ?? null,
    seller_label: value.seller_label ?? null,
    header_color: value.header_color ?? null,
    quote_date: value.quote_date ?? null,
    city_hint: value.city_hint ?? null,
    venue_hint: value.venue_hint ?? null,
    listings: value.listings.map(sanitizeListingFacePrice),
    partial,
  }
}

// input: { imageDataUrl?, text?, eventContext? }
// 返回 { seller_label, listings: [...] }（listings 为模型原始抽取，未归一化）
export async function parseListings({ imageDataUrl, text, eventContext = '' }) {
  // 配了代理就把「调模型」外包出去（用户无需自备 Key）。归一化/入库仍在本机做。
  if (proxyUrl()) {
    return callParseProxy('table', { images: imageDataUrl ? [imageDataUrl] : [], text, eventContext })
  }
  const model = config.PARSE_MODEL
  const hint = eventContext ? `\n（本场演唱会背景：${eventContext}）` : ''

  const userContent = []
  if (imageDataUrl) {
    userContent.push({ type: 'text', text: `请解析这张票务座位报价截图。${hint}` })
    userContent.push({ type: 'image_url', image_url: { url: imageDataUrl } })
  } else {
    userContent.push({ type: 'text', text: `请解析下面这段票务报价文本：${hint}\n\n${text}` })
  }

  // 一次调用 → salvage。jsonMode 开时用 response_format 逼合法 JSON(qwen-vl 支持不确定)。
  const callOnce = async (jsonMode) => {
    const resp = await chat({
      model,
      max_tokens: config.PARSE_MAX_TOKENS,   // 治本:防大表 JSON 被截断
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: userContent },
      ],
    })
    const content = resp?.choices?.[0]?.message?.content ?? ''
    return { content, ...salvageJson(content) }
  }

  // 第一次尽量开 JSON 模式；若上游不支持 response_format 而报错 → 本会话起关掉，改走纯提示。
  let r
  try {
    r = await callOnce(jsonModeSupported)
  } catch (e) {
    if (jsonModeSupported) jsonModeSupported = false  // 多半是 response_format 被拒
    r = { content: '', value: null, partial: false }
  }
  // 只有**彻底没解析出**(连截断都救不回)才重试一次:关 JSON 模式再来。
  // partial(救回了部分) 或合法空数组(doc_type=other/poster) 都不重试——那已是正确结果。
  if (!r.value || !Array.isArray(r.value.listings)) {
    r = await callOnce(false)
  }
  if (!r.value || !Array.isArray(r.value.listings)) {
    const err = new Error('模型未返回可解析的 JSON')
    err.raw = r.content
    throw err
  }
  return finalizeParsedListings(r.value, r.partial)
}

const POSTER_SYSTEM = `你是演唱会**官方购票海报/票档图**的解析器。海报常见结构是「**色块座位图 + 颜色价格图例(PRICING)**」：
座位图上每个分区(如 A2/SM/1区)是一个**彩色区块**；右侧/一侧有个图例，把**每种颜色**对应到一个**原价(票面价)**。
你要得出「某区 = 某价」，必须走两步：先把图例的**颜色→价格**抄下来，再看每个区块是什么颜色、去图例里查到它的价。

**可能给你多张图**：有时座位图和价格图例分在不同图上（如图1只有座位、图2只有价格表）。请**综合所有图**关联，别只看一张。

请严格只输出 JSON，不要解释、不要 markdown 代码块。

输出格式：
{
  "doc_type": "这张/这几张图到底是什么。只能填以下之一：poster（官方购票海报/票档图，画的是座位图和票价）| ticket_table（黄牛/代理的逐座位报价表，一行一个座位带售价）| other（跟演唱会票务无关，如聊天记录、风景照、自拍、菜单、表情包等）",
  "event_info": {
    "artist": "海报上的艺人/团体名，如 'POND PHUWIN'；读不到则 null",
    "tour_name": "巡演/演唱会名，如 'SPACE SOUL-ODYSSEY'；没有则 null",
    "city": "城市，如 '曼谷'/'Bangkok'；没有则 null",
    "venue": "场馆，如 'IMPACT ARENA'；没有则 null",
    "show_dates": "演出日期，逗号分隔如 '8.21,8.22,8.23'；没有则 null",
    "face_currency": "票面价的币种代码，如 'THB'/'KRW'/'CNY'（看图例价格旁的货币单位）；看不出则 null"
  },
  "legend": [
    { "color": "颜色名，如 '青色/teal'、'橙色'、'蓝色'", "face_price": "该颜色对应原价数字，如 7900" }
  ],
  "price_tiers": [
    {
      "tier_name": "票种/档位名，如 'VIP'、'MG'、'内场'、'看台A'；海报上标了就填，没有则 null",
      "section_type": "内场 | 看台 | 山顶 | 其他（按原文/位置判断，看不出填 其他）",
      "section": "该档覆盖的区代码。单个如 'A2'；多个可紧凑写成 'F2,F7' 或同前缀范围 'F1-F8'（后端会自动展开）；没有则 null",
      "color": "该区块在座位图上呈现的颜色名（与 legend 里的写法一致）；无颜色图例的海报填 null",
      "face_price": "由 color 在 legend 中查到的原价数字；若价格直接写在区旁则直接读，没有则 null",
      "source_excerpt": "【必填】你据此判断的**逐字原文/依据**，如 'VIP 青色 7900 THB' 或 'A2 青色'。必须能在图中找到，不能杜撰。"
    }
  ]
}

规则：
- **先判 doc_type**。**不是 poster 时（无关图片、或黄牛报价表），price_tiers 必须返回 []**，
  legend 也返回 []，不要硬凑。判断错了让用户把脏数据当成原价基准，比少读几个区严重得多。
- **先填 legend**：把价格图例每个色卡逐条抄成「颜色名 + 价格」，这步是纯 OCR，最可靠，作为后续查价基准。
- **再填 price_tiers**：座位图上**每一个可见分区都要出一条，不遗漏**；先判断它的颜色(color)，再由 legend 查出 face_price。
- **一个票种/档位出一条**，该档覆盖的所有区写在 section 里，**可以用逗号或范围紧凑表达**：
  如 {"tier_name":"M&G","section":"F2,F7"} 或 {"tier_name":"VIP","section":"F1-F8,F10-F15"}。
  后端会自动把它展开成一区一条，**你不需要逐个枚举**（枚举上百个区会让输出爆炸）。
  范围写法必须是**同前缀**的（F1-F8 ✅、A1-B5 ❌ 这种跨前缀请改成逐个列出）。
- **一个区若有多个价位**（如同一区前排贵后排便宜）：按价位**拆成多条**（section 相同，价/颜色/tier_name 不同）。
- **同一价格可能是不同票种**（颜色不同，如 VIP 深蓝 / MG 黑 同价）：**分别成条、不要合并**；用 tier_name + color 区分。
- 颜色相近易混（如青/绿/薄荷绿、蓝/浅蓝），拿不准就给**最接近**的猜测，并在 source_excerpt 里注明，方便用户核对改正。
- 若海报**没有颜色图例**、价格直接写在分区旁：legend 填 []，每条 color 填 null，face_price 直接读区旁价格。
- 只保留数字价格。source_excerpt 必须真实存在于图中文字/图例。`

// 解析官方海报 → { legend, price_tiers }（未归一化，交前端确认）。
// imageDataUrls: 一张或多张海报图（座位图/价格图可分散在多张），合并分析。
export async function parsePoster({ imageDataUrls, imageDataUrl, eventContext = '', model } = {}) {
  const urls = imageDataUrls?.length ? imageDataUrls : (imageDataUrl ? [imageDataUrl] : [])
  if (!urls.length) throw new Error('parsePoster: 未提供海报图片')
  if (proxyUrl()) return callParseProxy('poster', { images: urls, eventContext })
  const hint = eventContext ? `（本场演唱会背景：${eventContext}）` : ''
  const many = urls.length > 1
    ? `请综合以下 ${urls.length} 张图（同一场演出，座位分布与价格图例可能分散在不同图上）解析票档与各区原价。${hint}`
    : `请解析这张官方购票海报的票档与原价。${hint}`

  const content = [{ type: 'text', text: many }]
  for (const url of urls) content.push({ type: 'image_url', image_url: { url } })

  const resp = await chat({
    model: model || config.POSTER_MODEL || config.PARSE_MODEL,
    vl_high_resolution_images: true, // 减少降采样，保住图例小字与细微色差
    messages: [
      { role: 'system', content: POSTER_SYSTEM },
      { role: 'user', content },
    ],
  })
  const raw = resp?.choices?.[0]?.message?.content ?? ''
  const { value: parsed, partial } = salvageJson(raw)   // 海报截断也能救回已完整的档
  if (!parsed || !Array.isArray(parsed.price_tiers)) {
    const err = new Error('模型未返回可解析的海报 JSON')
    err.raw = raw
    throw err
  }
  return {
    doc_type: parsed.doc_type ?? null,   // 供 checkPosterSanity 判断传没传错图
    event_info: parsed.event_info && typeof parsed.event_info === 'object' ? parsed.event_info : {},
    legend: Array.isArray(parsed.legend) ? parsed.legend : [],
    price_tiers: parsed.price_tiers,
    partial,
  }
}

export { extractJson, salvageJson, finalizeParsedListings }
