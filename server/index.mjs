// 抢票比价 agent 后端。
// 流程：/api/parse 上传截图/文本 → Qwen-VL 解析 + 归一化（原图立即落盘、建 upload 溯源锚点）
//       → 前端人工确认 → /api/listings/confirm 入库（快照式）
//       → /api/rank 按分层偏好+预算排序 → /api/track 追踪价格波动。
import 'dotenv/config'
import express from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import db, { UPLOAD_DIR } from './db.mjs'
import { config } from './llm.mjs'
import { parseListings, parsePoster } from './parse.mjs'
import { normalizeListing, inferSectionType, normalizeSection, splitSections, parsePrice, positionKey } from './lib/normalize.mjs'
import { fingerprint } from './lib/fingerprint.mjs'
import { rankListings, attachTierCandidates, RANK_MODES, DEFAULT_RANK_MODE } from './lib/rank.mjs'
import { attachFace } from './lib/markup.mjs'
import { computeEventInfoFill, isCurrencyCode } from './lib/eventinfo.mjs'
import { dedupeSourcesByUpload, buildPositionTrack } from './lib/track.mjs'
import { compareFaces, autoSeedFaces } from './lib/facecheck.mjs'
import { checkUploadSanity, checkPosterSanity } from './lib/validate.mjs'

// 这几类海报问题要拦下来问用户，且**期间不补全 events 基本信息**
const POSTER_BLOCKING = new Set(['not_poster', 'is_ticket_table', 'artist_mismatch'])
import { deleteEventCascade } from './lib/deleteEvent.mjs'
import { createJobStore } from './lib/jobs.mjs'
import { COOKIE_NAME, tokenFor, checkToken, parseCookie, createRateLimiter } from './lib/auth.mjs'

const app = express()
// 海报解析的后台任务登记簿（内存态；重启会丢进行中的任务，图已落盘可重解析）
const parseJobs = createJobStore()
app.set('trust proxy', true)   // 经 Cloudflare 隧道时拿真实客户端 IP（仅用于登录限速）
app.use(express.json({ limit: '30mb' }))
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } })

const PORT = Number(process.env.PORT || 8788)
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const DIST = path.join(ROOT, 'dist')

// ── 口令网关（单用户）─────────────────────────────────
// APP_PASSCODE 为空 = 不启用（本地 dev 默认不挡）。上公网隧道时务必设一个。
const PASSCODE = String(process.env.APP_PASSCODE || '').trim()
const AUTH_ON = PASSCODE.length > 0
const EXPECTED_TOKEN = AUTH_ON ? tokenFor(PASSCODE, 'ticket-agent') : ''
const loginLimiter = createRateLimiter({ max: 5, windowMs: 60_000 })

const isAuthed = (req) => checkToken(parseCookie(req.headers.cookie)[COOKIE_NAME], EXPECTED_TOKEN)

app.post('/api/login', (req, res) => {
  if (!AUTH_ON) return res.json({ ok: true, auth: false })
  const ip = req.ip || 'unknown'
  if (loginLimiter.blocked(ip)) return res.status(429).json({ error: '尝试太频繁，请一分钟后再试' })
  const given = String((req.body || {}).passcode ?? '')
  if (tokenFor(given, 'ticket-agent') !== EXPECTED_TOKEN) {
    loginLimiter.fail(ip)
    return res.status(401).json({ error: '口令不对' })
  }
  loginLimiter.reset(ip)
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https'
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${EXPECTED_TOKEN}; HttpOnly; Path=/; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`)
  res.json({ ok: true })
})

// 网关本体：挡住除 /api/login、/api/config 外的一切（含 /api/files 原图）。
app.use((req, res, next) => {
  if (!AUTH_ON || isAuthed(req)) return next()
  if (req.path === '/api/login' || req.path === '/api/config') return next()
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'auth' })
  return next()   // 页面/静态资源放行，让前端自己弹口令框
})

// ── 配置 ─────────────────────────────────────────────
app.get('/api/config', (req, res) => {
  res.json({ parseModel: config.PARSE_MODEL, hasKey: config.hasKey, authRequired: AUTH_ON && !isAuthed(req) })
})

// 上传的原图对外可访问，供前端「来源」链接回看（溯源）。
app.use('/api/files', express.static(UPLOAD_DIR))

// ── 演唱会 events ────────────────────────────────────
// 每场带上数据量，供删除确认框显示"你到底在删什么"。DELETE 路由也复用这段。
const EVENTS_SQL = `
  SELECT e.*,
    (SELECT COUNT(*) FROM listings    l WHERE l.event_id = e.id) AS listing_count,
    (SELECT COUNT(*) FROM uploads     u WHERE u.event_id = e.id) AS upload_count,
    (SELECT COUNT(*) FROM event_tiers t WHERE t.event_id = e.id) AS tier_count,
    (SELECT COUNT(*) FROM watchlist   w WHERE w.event_id = e.id) AS watch_count
  FROM events e ORDER BY e.created_at DESC
`
app.get('/api/events', (_req, res) => {
  res.json(db.prepare(EVENTS_SQL).all())
})

// 删除整场演唱会：连带原价基准、全部报价快照、上传原图、关注列表。
// **不可逆、不留备份**（用户明确要求），所以前端要求手打艺人名才放行。
app.delete('/api/events/:id', (req, res) => {
  const id = Number(req.params.id)
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(id)
  if (!ev) return res.status(404).json({ error: 'not found' })

  // 1. 级联删库（事务内，外键安全顺序）。用户明确要求不留备份，删了就是删了。
  let result
  try { result = deleteEventCascade(db, id) }
  catch (e) { return res.status(500).json({ error: `删除失败（已回滚）：${e.message}` }) }

  // 2. 删盘上原图（失败忽略，文件可能已不在）
  let filesDeleted = 0
  for (const f of result.files) {
    try { fs.unlinkSync(path.join(UPLOAD_DIR, f)); filesDeleted++ } catch { /* 已不在 */ }
  }

  // 3. 顺带带回删除后的列表：手机走隧道时每个来回要 0.6~5s，能省一个是一个
  const events = db.prepare(EVENTS_SQL).all()
  res.json({ ok: true, artist: ev.artist, deleted: { ...result, filesDeleted }, events })
})
app.post('/api/events', (req, res) => {
  const { artist, tour_name, city, venue, show_dates, face_currency, face_fx_to_cny } = req.body || {}
  if (!artist) return res.status(400).json({ error: 'artist 必填' })
  if (!isCurrencyCode(face_currency)) return res.status(400).json({ error: '\u7968\u9762\u5e01\u79cd\u5fc5\u9009' })
  const faceFx = Number(face_fx_to_cny)
  if (!Number.isFinite(faceFx) || faceFx <= 0) return res.status(400).json({ error: '\u7968\u9762\u6c47\u7387\u5fc5\u987b\u5927\u4e8e 0' })
  const info = db.prepare(
    'INSERT INTO events (artist, tour_name, city, venue, show_dates, face_currency, face_fx_to_cny) VALUES (?,?,?,?,?,?,?)'
  ).run(artist, tour_name ?? null, city ?? null, venue ?? null, show_dates ?? null,
        face_currency, faceFx)
  res.json(db.prepare('SELECT * FROM events WHERE id=?').get(info.lastInsertRowid))
})

// 编辑演唱会基本信息（概览页「编辑」）。只改传来的列（部分 patch）；列名取自固定白名单，
// 不接受任意列名（值仍走参数化，防注入）。artist 若传必须非空（它是身份/删除确认锚点）。
const EDITABLE_EVENT_COLS = new Set(['artist', 'tour_name', 'city', 'venue', 'show_dates', 'face_currency', 'face_fx_to_cny'])
app.patch('/api/events/:id', (req, res) => {
  const id = Number(req.params.id)
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(id)
  if (!ev) return res.status(404).json({ error: '演唱会不存在' })
  const sets = [], vals = []
  for (const [k, v] of Object.entries(req.body || {})) {
    if (!EDITABLE_EVENT_COLS.has(k)) continue
    if (k === 'artist' && !String(v ?? '').trim()) return res.status(400).json({ error: '艺人/团体不能为空' })
    if (k === 'face_fx_to_cny') { sets.push('face_fx_to_cny=?'); vals.push(v != null && v !== '' ? Number(v) : 1); continue }
    sets.push(`${k}=?`); vals.push(v === '' ? null : v ?? null)
  }
  if (!sets.length) return res.status(400).json({ error: '没有可更新的字段' })
  db.prepare(`UPDATE events SET ${sets.join(', ')} WHERE id=?`).run(...vals, id)
  res.json(db.prepare('SELECT * FROM events WHERE id=?').get(id))
})

function fileUrlOf(uploadRow) {
  return uploadRow.file_path ? `/api/files/${uploadRow.file_path}` : null
}

// 把归一化结果补上 fingerprint，供前端展示与后续入库。
function enrich(normalized) {
  return { ...normalized, fingerprint: fingerprint(normalized) }
}

// 保存一张上传图片到磁盘 + 建 uploads 行，返回 upload 行。供解析截图/海报共用。
function saveImageUpload(eventId, file, sourceType) {
  const ext = (path.extname(file.originalname) || '.png').toLowerCase()
  const fname = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`
  fs.writeFileSync(path.join(UPLOAD_DIR, fname), file.buffer)
  const info = db.prepare(
    'INSERT INTO uploads (event_id, source_type, file_path, original_filename) VALUES (?,?,?,?)'
  ).run(eventId, sourceType, fname, file.originalname)
  return db.prepare('SELECT * FROM uploads WHERE id=?').get(info.lastInsertRowid)
}

// 用海报读到的 event_info 补全该 event **空白**的基本信息列（不覆盖已填）。返回补全的 {字段:值}。
// 计算逻辑在纯函数 computeEventInfoFill（有单测）；这里只负责取行、按 patch 写库。
const ALLOWED_FILL_COLS = new Set(['tour_name', 'city', 'venue', 'show_dates', 'face_currency', 'face_fx_to_cny'])
function fillEventInfoFromPoster(eventId, info) {
  const ev = db.prepare('SELECT * FROM events WHERE id=?').get(eventId)
  if (!ev) return {}
  const patch = computeEventInfoFill(ev, info)
  for (const [col, val] of Object.entries(patch)) {
    if (ALLOWED_FILL_COLS.has(col)) db.prepare(`UPDATE events SET ${col}=? WHERE id=?`).run(val, eventId)
  }
  return patch
}

// ── 官方海报（功能0，可选）──────────────────────────
// 解析海报 → 票档原价表（未入库，交前端确认）
// 海报可能分散在多张图（座位图 + 单独价格表），一次全收、合并分析。
// ⚠️ 海报解析实测 85s(qwen) ~ 554s(豆包) → **异步**：先落盘存图、立刻返回 job_id，
// 后台慢慢解析，前端轮询 /api/parse-jobs/:id。用户不必干等，可以照常去传报价表。
app.post('/api/parse-poster', upload.array('image'), async (req, res) => {
  const eventId = Number(req.body.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const files = req.files || []
  if (!files.length) return res.status(400).json({ error: '请上传海报图片(field: image)' })

  // 存图是快的，先做完 → 前端马上能显示缩略图
  const rows = files.map((f) => saveImageUpload(eventId, f, 'poster'))
  const imageDataUrls = files.map((f) => `data:${f.mimetype};base64,${f.buffer.toString('base64')}`)
  const posterUploads = rows.map((r) => ({ id: r.id, file_url: fileUrlOf(r) }))
  // meta 带上缩略图：用户切页面再回来时要能立刻看到「这批图正在解析」，而不是白等
  const job = parseJobs.create({ kind: 'poster', event_id: eventId, meta: { poster_uploads: posterUploads } })

  res.status(202).json({
    job_id: job.id,
    poster_upload_id: rows[0].id,
    poster_uploads: posterUploads,
    file_url: fileUrlOf(rows[0]),
  })

  // 响应已发出，后面全在后台跑；任何异常都只能记进 job，不能再动 res。
  runPosterJob(job.id, { eventId, imageDataUrls, eventContext: req.body.eventContext || '', rows })
})

// 后台执行海报解析并把结果结算进 job。**不 throw**——调用方不 await。
async function runPosterJob(jobId, { eventId, imageDataUrls, eventContext, rows }) {
  try {
    const parsed = await parsePoster({ imageDataUrls, eventContext, model: config.POSTER_MODEL })

    // 用户中途点了「取消解析」→ 结果作废，并清掉这批已落盘的海报图。
    // ⚠️ 必须在 fillEventInfoFromPoster 之前判：那一步会把海报读到的场馆/日期写进 events，
    // 取消了还写就等于用一张用户已经不要的图改了这场的基本信息。
    if (parseJobs.isCancelled(jobId)) { for (const r of rows) dropUpload(r); return }

    const { event_info, legend, price_tiers } = parsed

    // 兜底：传错团/传错图/读不出价 → 只警告不拦截，交前端问用户
    const ev = db.prepare('SELECT * FROM events WHERE id=?').get(eventId)
    const sanity = checkPosterSanity(parsed, ev)
    // 海报截断救回部分档:非阻塞提示(不进 POSTER_BLOCKING)→ 不影响补全判断,只提醒可能不全。
    if (parsed.partial) sanity.warnings.push({
      code: 'partial',
      message: '这张海报可能没读全（内容太长被截断，已保留能读到的部分），建议重传核对。',
    })
    const blocked = sanity.warnings.some((w) => POSTER_BLOCKING.has(w.code))

    // ⚠️ 有可疑警告时**绝不补全基本信息**：传错团的海报会把别的演出的场馆/日期
    // 静默写进当前场次。用户在前端确认无误后，由 /api/event-tiers/confirm 再补。
    const filled = blocked ? {} : fillEventInfoFromPoster(eventId, event_info)
    // ⚠️ 模型常把一个票种覆盖的多个区塞进一个 section（"F2,F7" / "F1-F8"），
    // 必须过 splitSections 展开成一区一条，否则确认页会出现黏成一坨的标签。
    const tiers = price_tiers.flatMap((t) => {
      const secs = splitSections(t.section)
      const base = {
        tier_name: t.tier_name ?? null,
        color: t.color ?? null,
        face_price: parsePrice(t.face_price),
        currency: t.currency || 'CNY',
        source_excerpt: t.source_excerpt ?? null,
      }
      if (secs.length === 0) return [{ ...base, section: null, section_type: t.section_type || null }]
      return secs.map((s) => ({ ...base, section: s, section_type: t.section_type || inferSectionType(s) }))
    })
    // 溯源锚点取第一张（简化；确认页会展示全部缩略图供对照）
    parseJobs.succeed(jobId, {
      poster_upload_id: rows[0].id,
      poster_uploads: rows.map((r) => ({ id: r.id, file_url: fileUrlOf(r) })),
      file_url: fileUrlOf(rows[0]),
      legend,
      tiers,
      filled, // 从海报补全的基本信息字段（有警告时为空，等用户确认后再补）
      doc_type: parsed.doc_type ?? null,
      event_info,              // 用户确认无误后回传给 confirm 去补全
      warnings: sanity.warnings,
    })
  } catch (err) {
    console.error('[parse-poster] failed:', err)
    parseJobs.fail(jobId, new Error(`海报解析失败：${err.message}`), err.raw)
  }
}

// 轮询单个任务。pending 时前端继续等；done 时 result 就是原先同步版的响应体。
app.get('/api/parse-jobs/:id', (req, res) => {
  const job = parseJobs.get(req.params.id)
  if (!job) return res.status(404).json({ error: '任务不存在或已过期（server 重启会丢失进行中的任务，重新解析即可）' })
  res.json(job)
})

// 领取解析结果（一次性）。前端入库前必须先拿到 ok:true，避免「当次轮询」与
// 「切场/刷新后捡回」两条路重复写入同一张表的报价。
app.post('/api/parse-jobs/:id/claim', (req, res) => {
  res.json({ ok: parseJobs.claim(req.params.id) })
})

// 取消解析。模型请求停不掉，但结果会被丢弃、已落盘的图会清掉（见 runTableJob）。
app.delete('/api/parse-jobs/:id', (req, res) => {
  const job = parseJobs.cancel(req.params.id)
  if (!job) return res.status(404).json({ error: '任务不存在或已结束' })
  res.json(job)
})

// 按场次列任务：用户中途离开海报流程再回来时，用它捡回还在跑/已跑完的解析。
app.get('/api/parse-jobs', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  res.json(parseJobs.listByEvent(eventId))
})

// 确认写入 event_tiers（先清掉该 event 旧的，再整表写入）
app.post('/api/event-tiers/confirm', (req, res) => {
  const { event_id, poster_upload_id, tiers, event_info, allow_empty } = req.body || {}
  if (!event_id || !Array.isArray(tiers)) return res.status(400).json({ error: 'event_id / tiers 必填' })

  // 护栏：本路由是「先清空再整表写入」，空数组会**静默抹掉**已确认的原价基准
  // （PPW 42 条 / TXT 123 条）。要清空必须显式说明意图。
  const existing = db.prepare('SELECT COUNT(*) n FROM event_tiers WHERE event_id=?').get(Number(event_id)).n
  if (tiers.length === 0 && existing > 0 && !allow_empty) {
    return res.status(400).json({ error: `拒绝用空列表覆盖已有的 ${existing} 条原价基准。真要清空请带 allow_empty:true。` })
  }

  // 用户在确认页点了「确认无误」→ 此时才补全基本信息（parse-poster 有警告时跳过了）
  const filled = event_info ? fillEventInfoFromPoster(Number(event_id), event_info) : {}

  db.prepare('DELETE FROM event_tiers WHERE event_id=?').run(Number(event_id))
  const ins = db.prepare(`INSERT INTO event_tiers
    (event_id, tier_name, section_type, section, face_price, currency, poster_upload_id, source_excerpt)
    VALUES (?,?,?,?,?,?,?,?)`)
  let n = 0
  for (const t of tiers) {
    // 用户也可能在「＋区」里手打 "F2,F7"，同样展开成多条
    for (const sec of splitSections(t.section)) {
      ins.run(
        Number(event_id), t.tier_name ?? null,
        t.section_type || inferSectionType(sec), sec,
        parsePrice(t.face_price), t.currency || 'CNY',
        // 每条自带的溯源优先：概览页「校对档位」是把**已入库**的档整表重写回来，
        // 若只认顶层参数，校对一次就把各档到海报的关联抹平了。
        t.poster_upload_id ?? poster_upload_id ?? null,
        t.source_excerpt ?? null
      )
      n++
    }
  }
  res.json({ inserted: n, filled })
})

app.get('/api/event-tiers', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  res.json(db.prepare('SELECT * FROM event_tiers WHERE event_id=? ORDER BY face_price DESC').all(eventId))
})

// ── 报价原价互校海报 ────────────────────────────────
// 海报判色易错(外圈尤甚),但报价表格截图解析准且常带原价列 → 聚合报价原价和 tiers 比对,
// 给「采纳建议」;人工点了才写(涉钱 human-in-loop)。纯函数见 lib/facecheck.mjs。
app.get('/api/face-check', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const listings = db.prepare('SELECT id, upload_id, section, price, face_price, seller_label, source_excerpt, source_bbox FROM listings WHERE event_id=? AND face_price IS NOT NULL').all(eventId)
  const tiers = db.prepare('SELECT section, face_price FROM event_tiers WHERE event_id=?').all(eventId)
  const ignored = db.prepare('SELECT section FROM face_check_ignored WHERE event_id=?').all(eventId).map((r) => r.section)
  res.json({ suggestions: compareFaces(listings, tiers, ignored) })
})

// 「✕ 删除」一条校对建议 = 记一笔忽略。建议是实时算出来的、没有实体行可删，
// 所以只能记「别再提示这个区」。不动 listings、不动 event_tiers —— 纯粹是提示层面的取舍。
app.post('/api/face-check/ignore', (req, res) => {
  const { event_id, section } = req.body || {}
  const sec = normalizeSection(section)
  if (!event_id || !sec) return res.status(400).json({ error: 'event_id / section 必填' })
  db.prepare('INSERT OR IGNORE INTO face_check_ignored (event_id, section) VALUES (?,?)').run(Number(event_id), sec)
  const listings = db.prepare('SELECT id, upload_id, section, price, face_price, seller_label, source_excerpt, source_bbox FROM listings WHERE event_id=? AND face_price IS NOT NULL').all(Number(event_id))
  const tiers = db.prepare('SELECT section, face_price FROM event_tiers WHERE event_id=?').all(Number(event_id))
  const ignored = db.prepare('SELECT section FROM face_check_ignored WHERE event_id=?').all(Number(event_id)).map((r) => r.section)
  res.json({ ok: true, suggestions: compareFaces(listings, tiers, ignored) })
})

// 采纳建议:改/补 event_tiers 的原价。只允许显式列出的 {section, face_price} 对。
app.post('/api/face-check/apply', (req, res) => {
  const { event_id, fixes } = req.body || {}
  const eventId = Number(event_id)
  if (!eventId || !Array.isArray(fixes) || fixes.length === 0) return res.status(400).json({ error: 'event_id / fixes 必填' })
  const ev = db.prepare('SELECT face_currency FROM events WHERE id=?').get(eventId)
  if (!ev) return res.status(404).json({ error: 'event 不存在' })
  const upd = db.prepare('UPDATE event_tiers SET face_price=? WHERE event_id=? AND section=?')
  const ins = db.prepare(`INSERT INTO event_tiers (event_id, tier_name, section_type, section, face_price, currency, source_excerpt)
    VALUES (?,?,?,?,?,?,?)`)
  let updated = 0, inserted = 0
  db.exec('BEGIN')
  try {
    for (const f of fixes) {
      const sec = normalizeSection(f.section)
      const price = parsePrice(f.face_price)
      if (!sec || price == null) continue
      const r = upd.run(price, eventId, sec)
      if (r.changes > 0) updated += r.changes
      else { ins.run(eventId, null, inferSectionType(sec), sec, price, ev.face_currency || 'CNY', '来自报价截图校对'); inserted++ }
    }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  res.json({ updated, inserted })
})

// ── 待核对原价的核对/改/删（自动 seed 的 provisional 档，人工确认口） ──────
// 一键把该 event 全部待核对档标为已核对（provisional 0）。
app.post('/api/event-tiers/review', (req, res) => {
  const eventId = Number(req.body?.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const r = db.prepare('UPDATE event_tiers SET provisional=0 WHERE event_id=? AND provisional=1').run(eventId)
  res.json({ confirmed: r.changes })
})

// 改一条档：原价 / 待核对标记 / 区名 / 票种名 / 区域类别（概览页人工校对用）。
// 只认白名单字段；手工改任一业务字段都视为已核对（provisional=0），除非显式传 provisional。
const TIER_PATCH_COLS = ['section', 'tier_name', 'section_type', 'face_price', 'provisional']
app.patch('/api/event-tiers/:id', (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM event_tiers WHERE id=?').get(id)
  if (!cur) return res.status(404).json({ error: 'not found' })
  const b = req.body || {}
  const touched = TIER_PATCH_COLS.some((k) => b[k] !== undefined)
  // section 过 normalizeSection（改名场景，如 F102 → 102）；不许改成空
  const section = b.section !== undefined ? normalizeSection(b.section) : cur.section
  if (b.section !== undefined && !section) return res.status(400).json({ error: 'section 不能为空' })
  const face_price = b.face_price !== undefined ? parsePrice(b.face_price) : cur.face_price
  const tier_name = b.tier_name !== undefined ? (b.tier_name || null) : cur.tier_name
  const section_type = b.section_type !== undefined ? (b.section_type || null) : cur.section_type
  const prov = b.provisional != null ? (b.provisional ? 1 : 0) : (touched ? 0 : cur.provisional)
  db.prepare('UPDATE event_tiers SET section=?, tier_name=?, section_type=?, face_price=?, provisional=? WHERE id=?')
    .run(section, tier_name, section_type, face_price, prov, id)
  res.json(db.prepare('SELECT * FROM event_tiers WHERE id=?').get(id))
})

// 新增一条档（概览页「加区 / 别名到某档 / 复制到某档」用）。section 过 splitSections 可展开多条。
// 手动新增默认已核对（provisional 列默认 0）。
app.post('/api/event-tiers', (req, res) => {
  const { event_id, section, face_price, tier_name, section_type } = req.body || {}
  const eventId = Number(event_id)
  if (!eventId || section == null || String(section).trim() === '') {
    return res.status(400).json({ error: 'event_id / section 必填' })
  }
  const secs = splitSections(section)
  if (!secs.length) return res.status(400).json({ error: 'section 无效' })
  const ev = db.prepare('SELECT face_currency FROM events WHERE id=?').get(eventId)
  if (!ev) return res.status(404).json({ error: 'event 不存在' })
  const ins = db.prepare(`INSERT INTO event_tiers (event_id, tier_name, section_type, section, face_price, currency, source_excerpt)
    VALUES (?,?,?,?,?,?,?)`)
  let n = 0
  for (const sec of secs) {
    ins.run(eventId, tier_name || null, section_type || inferSectionType(sec), sec, parsePrice(face_price), ev.face_currency || 'CNY', '概览页手动添加')
    n++
  }
  res.json({ inserted: n })
})

// 删一条档（删掉误建的自动原价 / 错标副本）。
app.delete('/api/event-tiers/:id', (req, res) => {
  db.prepare('DELETE FROM event_tiers WHERE id=?').run(Number(req.params.id))
  res.json({ ok: true })
})

// 该 event 的官方海报图（source_type='poster'），供概览页展示座位图（/api/uploads 排除了 poster，故单开）。
app.get('/api/event-posters', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const rows = db.prepare(
    "SELECT id, file_path, created_at FROM uploads WHERE event_id=? AND source_type='poster' ORDER BY id"
  ).all(eventId)
  res.json(rows.map((u) => ({ id: u.id, file_url: fileUrlOf(u), created_at: u.created_at })))
})

// ── 解析 /api/parse ──────────────────────────────────
// multipart: field 'image' + event_id [+ eventContext]；或 JSON: { event_id, text, eventContext }
// ⚠️ 和海报一样改成**异步**：长表实测 184s(qwen3-vl-flash) ~ 400s(豆包)。
// 先落盘存图、立刻返回 job_id，后台慢慢解析，前端轮询。
app.post('/api/parse', upload.single('image'), async (req, res) => {
  const eventId = Number(req.body.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const eventContext = req.body.eventContext || ''

  let uploadRow
  if (req.file) {
    // 原图立即落盘（溯源永久留存）
    uploadRow = saveImageUpload(eventId, req.file, 'image')
  } else if (req.body.text) {
    const info = db.prepare(
      'INSERT INTO uploads (event_id, source_type, raw_text) VALUES (?,?,?)'
    ).run(eventId, 'text', req.body.text)
    uploadRow = db.prepare('SELECT * FROM uploads WHERE id=?').get(info.lastInsertRowid)
  } else {
    return res.status(400).json({ error: '请提供 image 或 text' })
  }

  const job = parseJobs.create({ kind: 'table', event_id: eventId, meta: { upload_id: uploadRow.id } })
  res.status(202).json({
    job_id: job.id,
    upload_id: uploadRow.id,
    source_type: uploadRow.source_type,
    file_url: fileUrlOf(uploadRow),
  })

  const dataUrl = req.file ? `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}` : null
  runTableJob(job.id, { eventId, eventContext, uploadRow, dataUrl, text: req.body.text })
})

// 删掉一条已落盘但不要了的 upload（取消解析时用）。不清就会在上传历史里留 0 报价的空记录。
function dropUpload(uploadRow) {
  if (!uploadRow) return
  try {
    db.prepare('DELETE FROM listings WHERE upload_id=?').run(uploadRow.id)
    db.prepare('DELETE FROM uploads WHERE id=?').run(uploadRow.id)
    if (uploadRow.file_path) fs.unlinkSync(path.join(UPLOAD_DIR, uploadRow.file_path))
  } catch { /* 已经不在就算了 */ }
}

// 后台执行报价表解析。**不 throw**——调用方不 await。
async function runTableJob(jobId, { eventId, eventContext, uploadRow, dataUrl, text }) {
  try {
    const parsed = dataUrl
      ? await parseListings({ imageDataUrl: dataUrl, eventContext })
      : await parseListings({ text, eventContext })

    // 用户中途点了「取消解析」→ 结果作废，并清掉已落盘的 upload 行
    if (parseJobs.isCancelled(jobId)) { dropUpload(uploadRow); return }

    const rows = parsed.listings.map((l) =>
      enrich(normalizeListing({ ...l, seller_label: l.seller_label ?? parsed.seller_label }))
    )

    // 来源标签建议：卖家名 +（表头颜色，帮区分同名不同色的表）
    const suggestedSeller = [parsed.seller_label, parsed.header_color && `(${parsed.header_color}表)`]
      .filter(Boolean).join('')
    // 兜底：传错团/传错图/一行没读出来 → 只警告不拦截，交用户定夺
    const ev = db.prepare('SELECT * FROM events WHERE id=?').get(eventId)
    // 传归一化后的行：打包列检查必须看拆完的结果（见 validate.mjs 注释）
    const sanity = checkUploadSanity(parsed, ev, rows)
    // 截断救回的部分结果:非阻塞警告(不在前端 BLOCKING 里)→ 照常进确认页,只提示可能不全。
    if (parsed.partial) sanity.warnings.push({
      code: 'partial',
      message: '这张表可能没读全（内容太长被截断，已保留能读到的部分），建议重传这张核对。',
    })
    parseJobs.succeed(jobId, {
      upload_id: uploadRow.id,
      source_type: uploadRow.source_type,
      file_url: fileUrlOf(uploadRow),
      raw_text: uploadRow.raw_text ?? null,
      seller_label: parsed.seller_label,
      header_color: parsed.header_color ?? null,
      suggested_seller: suggestedSeller || null,
      quote_date_hint: parsed.quote_date ?? null,
      doc_type: parsed.doc_type ?? null,
      artist_hint: parsed.artist_hint ?? null,
      city_hint: parsed.city_hint ?? null,
      venue_hint: parsed.venue_hint ?? null,
      warnings: sanity.warnings,
      rows, // 未入库，交前端确认/编辑
    })
  } catch (err) {
    console.error('[parse] failed:', err)
    // 解析失败的图不该留在上传历史里当 0 报价记录
    dropUpload(uploadRow)
    parseJobs.fail(jobId, new Error(`解析失败：${err.message}`), err.raw)
  }
}

// 报价日期 → captured_at（可排序 datetime 形状）。无则用当下。
function capturedAtFrom(quoteDate) {
  if (quoteDate && /^\d{4}-\d{2}-\d{2}$/.test(quoteDate)) return `${quoteDate} 12:00:00`
  if (quoteDate && String(quoteDate).trim()) return String(quoteDate).trim()
  return null // 交给 SQL 默认 datetime('now')
}

// ── 确认入库 /api/listings/confirm ───────────────────
// body: { upload_id?, event_id, rows[], seller_label?, quote_date? }
app.post('/api/listings/confirm', (req, res) => {
  let { upload_id, event_id, rows, seller_label, quote_date } = req.body || {}
  if (!event_id || !Array.isArray(rows)) {
    return res.status(400).json({ error: 'event_id / rows 必填' })
  }
  if (!upload_id) {
    const raw = rows.map((r) => r.source_excerpt).filter(Boolean).join('\n') || null
    upload_id = db.prepare(
      "INSERT INTO uploads (event_id, source_type, raw_text) VALUES (?, 'text', ?)"
    ).run(event_id, raw).lastInsertRowid
  }
  // 把来源标签/报价日期写回 upload（供下方历史按来源归行、趋势用报价日期）
  db.prepare('UPDATE uploads SET seller_label=COALESCE(?, seller_label), quote_date=COALESCE(?, quote_date) WHERE id=?')
    .run(seller_label ?? null, quote_date ?? null, upload_id)

  const capAt = capturedAtFrom(quote_date)
  const insert = db.prepare(`INSERT INTO listings
    (upload_id, event_id, seller_label, show_date, section_type, section, section_scope, row_label, row_rank,
     seat_no, quantity, price, face_price, currency, status, note,
     source_excerpt, source_bbox, source_locator, fingerprint, captured_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, COALESCE(?, datetime('now')))`)
  let n = 0
  for (const r0 of rows) {
    const r = normalizeListing(r0)
    if (seller_label) r.seller_label = seller_label
    else if (r0.seller_override) r.seller_label = r0.seller_override
    const fp = fingerprint(r)
    insert.run(
      upload_id, event_id, r.seller_label, r.show_date, r.section_type, r.section, r.section_scope,
      r.row_label, r.row_rank, r.seat_no, r.quantity, r.price, r.face_price, r.currency, r.status, r.note,
      r.source_excerpt, r.source_bbox, r.source_locator, fp, capAt
    )
    n++
  }

  // 自动建立原价基准(待核对)：报价截图通常自带原价且解析准，不必等海报。
  // 只对 tiers 里**还没有**的区、且**≥2 条报价一致**的自动填，标 provisional=1，
  // 概览页一眼确认即可。绝不覆盖已存在的档(海报确认/手动)；孤证走 face-check 存疑建议。
  let seeded = 0
  // ⚠️ 不再只取有原价的行：没有原价的区**也要建档**（只建区、价留空），
  // 否则用户在报价表里见过的区在许愿池/票价种类里根本找不到。
  const quoteRows = db.prepare("SELECT section, price, face_price, source_excerpt FROM listings WHERE event_id=? AND section_scope='exact'").all(event_id)
  const curTiers = db.prepare('SELECT section, face_price FROM event_tiers WHERE event_id=?').all(event_id)
  const seeds = autoSeedFaces(quoteRows, curTiers)
  if (seeds.length) {
    const cur = db.prepare('SELECT face_currency FROM events WHERE id=?').get(event_id)?.face_currency || 'CNY'
    const insTier = db.prepare(`INSERT INTO event_tiers
      (event_id, tier_name, section_type, section, face_price, currency, source_excerpt, provisional)
      VALUES (?,?,?,?,?,?,?,1)`)
    for (const s of seeds) {
      insTier.run(event_id, null, inferSectionType(s.section), s.section, s.face_price, cur,
        s.face_price == null
          ? '自动·报价截图里出现过这个区（原价待补）'
          : `自动·来自报价截图(${s.votes} 条一致)`)
      seeded++
    }
  }

  res.json({ inserted: n, upload_id, seeded_tiers: seeded })
})

// ── 上传历史 / 纠错 ─────────────────────────────────
// 某 event 的图片/文本上传（不含海报），带来源标签、报价日期、行数。供下方历史面板。
app.get('/api/uploads', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const rows = db.prepare(`
    SELECT u.*, (SELECT COUNT(*) FROM listings l WHERE l.upload_id=u.id) AS listing_count
    FROM uploads u
    WHERE u.event_id=? AND u.source_type!='poster'
    ORDER BY COALESCE(u.quote_date, u.created_at) DESC, u.id DESC
  `).all(eventId)
  res.json(rows.map((u) => ({ ...u, file_url: fileUrlOf(u) })))
})

// 该 event 已有的表名(seller_label)，供纠错页下拉选择——从源头挡住
// 「差一个空格就多一根线」的脏表名。表身份=精确字符串，这里只列选项，不做归一。
app.get('/api/sellers', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const rows = db.prepare(`
    SELECT seller_label FROM uploads WHERE event_id=? AND seller_label IS NOT NULL AND seller_label != ''
    UNION
    SELECT seller_label FROM listings WHERE event_id=? AND seller_label IS NOT NULL AND seller_label != ''
    ORDER BY seller_label
  `).all(eventId, eventId)
  res.json(rows.map((r) => r.seller_label))
})

// 某张表（upload）的所有 listing，供纠错抽屉编辑。
app.get('/api/uploads/:id/listings', (req, res) => {
  const rows = db.prepare('SELECT * FROM listings WHERE upload_id=? ORDER BY id').all(Number(req.params.id))
  res.json(rows)
})

// 改一条 listing（重归一化 + 重算 fingerprint）
app.patch('/api/listings/:id', (req, res) => {
  const id = Number(req.params.id)
  const cur = db.prepare('SELECT * FROM listings WHERE id=?').get(id)
  if (!cur) return res.status(404).json({ error: 'not found' })
  const merged = { ...cur, ...req.body, row: req.body.row_label ?? req.body.row ?? cur.row_label }
  const r = normalizeListing(merged)
  if (req.body.seller_label != null) r.seller_label = req.body.seller_label
  else r.seller_label = cur.seller_label
  const fp = fingerprint(r)
  db.prepare(`UPDATE listings SET seller_label=?, show_date=?, section_type=?, section=?, section_scope=?, row_label=?, row_rank=?,
    seat_no=?, quantity=?, price=?, face_price=?, status=?, note=?, source_excerpt=?, fingerprint=? WHERE id=?`)
    .run(r.seller_label, r.show_date, r.section_type, r.section, r.section_scope, r.row_label, r.row_rank,
         r.seat_no, r.quantity, r.price, r.face_price, r.status, r.note, r.source_excerpt, fp, id)
  res.json(db.prepare('SELECT * FROM listings WHERE id=?').get(id))
})

app.delete('/api/listings/:id', (req, res) => {
  db.prepare('DELETE FROM listings WHERE id=?').run(Number(req.params.id))
  res.json({ ok: true })
})

// 改整张表的来源标签/报价日期，级联到其 listings（seller 变了要重算 fingerprint）。
app.patch('/api/uploads/:id', (req, res) => {
  const id = Number(req.params.id)
  const u = db.prepare('SELECT * FROM uploads WHERE id=?').get(id)
  if (!u) return res.status(404).json({ error: 'not found' })
  const seller = req.body.seller_label ?? u.seller_label
  const qdate = req.body.quote_date ?? u.quote_date
  db.prepare('UPDATE uploads SET seller_label=?, quote_date=? WHERE id=?').run(seller, qdate, id)
  const capAt = capturedAtFrom(qdate)
  const rows = db.prepare('SELECT * FROM listings WHERE upload_id=?').all(id)
  const upd = db.prepare('UPDATE listings SET seller_label=?, fingerprint=?, captured_at=COALESCE(?, captured_at) WHERE id=?')
  for (const l of rows) {
    const fp = fingerprint({ ...l, seller_label: seller })
    upd.run(seller, fp, capAt, l.id)
  }
  res.json({ ok: true })
})

// 删整张表：listings + upload + 图片文件
app.delete('/api/uploads/:id', (req, res) => {
  const id = Number(req.params.id)
  const u = db.prepare('SELECT * FROM uploads WHERE id=?').get(id)
  if (!u) return res.status(404).json({ error: 'not found' })
  db.prepare('DELETE FROM listings WHERE upload_id=?').run(id)
  db.prepare('DELETE FROM uploads WHERE id=?').run(id)
  if (u.file_path) { try { fs.unlinkSync(path.join(UPLOAD_DIR, u.file_path)) } catch { /* 文件可能已不在 */ } }
  res.json({ ok: true })
})

// ── 关注 watchlist ──────────────────────────────────
app.get('/api/watchlist', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  res.json(db.prepare('SELECT position_key FROM watchlist WHERE event_id=?').all(eventId).map((r) => r.position_key))
})
app.post('/api/watchlist', (req, res) => {
  const { event_id, position_key } = req.body || {}
  if (!event_id || !position_key) return res.status(400).json({ error: 'event_id / position_key 必填' })
  db.prepare('INSERT OR IGNORE INTO watchlist (event_id, position_key) VALUES (?,?)').run(Number(event_id), position_key)
  res.json({ ok: true })
})
app.delete('/api/watchlist', (req, res) => {
  const { event_id, position_key } = req.body || {}
  if (!event_id || !position_key) return res.status(400).json({ error: 'event_id / position_key 必填' })
  db.prepare('DELETE FROM watchlist WHERE event_id=? AND position_key=?').run(Number(event_id), position_key)
  res.json({ ok: true })
})

// ── 聚合追踪 /api/watch-track ───────────────────────
// 只返回被关注的位置（跨表聚合）：趋势线(各报价日期最低在售价) + 各来源表缩略图。
app.get('/api/watch-track', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const keys = new Set(db.prepare('SELECT position_key FROM watchlist WHERE event_id=?').all(eventId).map((r) => r.position_key))
  if (keys.size === 0) return res.json({ positions: [] })

  const all = db.prepare('SELECT * FROM listings WHERE event_id=? ORDER BY captured_at').all(eventId)
  const up = db.prepare('SELECT id, file_path, source_type, seller_label, quote_date FROM uploads WHERE id=?')
  const today = new Date().toISOString().slice(0, 10)
  // listing 缺 seller_label 时回退到所属 upload 的（表的身份键，精确匹配，不归一）。
  const sellerOf = (l) => up.get(l.upload_id)?.seller_label || null

  const groups = new Map()
  for (const l of all) {
    const k = positionKey(l)
    if (!keys.has(k)) continue
    if (!groups.has(k)) {
      groups.set(k, {
        position_key: k,
        meta: { section: l.section, section_scope: l.section_scope, face_price: l.face_price, section_type: l.section_type, row_label: l.row_label, show_date: l.show_date, note: l.note },
        listings: [], sources: [],
      })
    }
    const g = groups.get(k)
    if (l.note && !g.meta.note) g.meta.note = l.note
    g.listings.push(l)
    // 来源缩略图（每条 listing 一张，关联其 upload 图）
    const u = up.get(l.upload_id)
    g.sources.push({
      listing_id: l.id, upload_id: l.upload_id, file_url: u ? fileUrlOf(u) : null,
      source_bbox: l.source_bbox, seller_label: l.seller_label || u?.seller_label,
      quote_date: u?.quote_date || String(l.captured_at).slice(0, 10),
      price: l.price, status: l.status, source_excerpt: l.source_excerpt,
    })
  }
  const positions = [...groups.values()].map((g) => {
    // 每表一根 carry-forward 阶梯线 + 最低价包络线（语义见 lib/track.mjs）。
    const track = buildPositionTrack(g.listings, { today, sellerOf })
    return {
      position_key: g.position_key,
      meta: g.meta,
      dates: track.dates,
      tables: track.tables,
      envelope: track.envelope,
      current: track.current,
      drop: track.drop,
      // 各表报价：**按 upload 去重**（同一次上传的截图只出一张，多座位不重复）；再按报价日期升序。
      sources: dedupeSourcesByUpload(g.sources).sort((a, b) => String(a.quote_date || '').localeCompare(String(b.quote_date || ''))),
    }
  })
  res.json({ positions })
})

// 取某 event 下"每个位置最新一条"快照（SQLite：MAX 聚合会带出同行其它列）。
// showDate 可选：只看某一场。
function latestListings(eventId, showDate) {
  const rows = showDate
    ? db.prepare('SELECT *, MAX(captured_at) AS _latest FROM listings WHERE event_id=? AND show_date=? GROUP BY fingerprint').all(eventId, showDate)
    : db.prepare('SELECT *, MAX(captured_at) AS _latest FROM listings WHERE event_id=? GROUP BY fingerprint').all(eventId)
  const up = db.prepare('SELECT id, file_path, source_type, raw_text FROM uploads WHERE id=?')
  return rows.map((r) => {
    const u = up.get(r.upload_id)
    return { ...r, file_url: u ? fileUrlOf(u) : null, source_type: u?.source_type }
  })
}

// 原价查找表：按分区代码 section → face_price（票面，当地币种）。event_tiers 里同区可能多档取其一。
function faceLookup(eventId) {
  const rows = db.prepare('SELECT section, face_price FROM event_tiers WHERE event_id=? AND face_price IS NOT NULL').all(eventId)
  const map = new Map()
  for (const t of rows) {
    const key = String(t.section ?? '').trim().toUpperCase()
    if (key && !map.has(key)) map.set(key, t.face_price)
  }
  return map
}
// ── 排序 /api/rank ───────────────────────────────────
app.post('/api/rank', (req, res) => {
  const { event_id, budget, tiers, show_date, mode } = req.body || {}
  if (!event_id) return res.status(400).json({ error: 'event_id 必填' })
  const ev = db.prepare('SELECT face_fx_to_cny FROM events WHERE id=?').get(Number(event_id))
  const fx = ev?.face_fx_to_cny ?? 1
  const eventTiers = db.prepare('SELECT section, face_price FROM event_tiers WHERE event_id=?').all(Number(event_id))
  const listings = attachTierCandidates(latestListings(Number(event_id), show_date || null), eventTiers)
  const result = rankListings(listings, {
    budget: budget == null ? Infinity : Number(budget),
    tiers: Array.isArray(tiers) ? tiers : [],
    // 未知模式回落默认，别让脏参数改变排序（涉钱结论要可预期）
    mode: RANK_MODES.some((m) => m.id === mode) ? mode : DEFAULT_RANK_MODE,
  })
  const faces = faceLookup(Number(event_id))
  const anyFace = faces.size > 0 || listings.some((l) => l.face_price != null)
  if (anyFace) {
    result.top = result.top ? attachFace(result.top, faces, fx) : null
    result.ranked = result.ranked.map((x) => attachFace(x, faces, fx))
    result.overBudget = result.overBudget.map((x) => attachFace(x, faces, fx))
    result.hasFaceValue = true
  }
  res.json(result)
})

// ── 追踪 /api/track ──────────────────────────────────
// 按 fingerprint 分组，返回每个位置的价格时间序列 + 最新状态（售罄）。
app.get('/api/track', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const showDate = req.query.show_date || null
  const all = (showDate
    ? db.prepare('SELECT * FROM listings WHERE event_id=? AND show_date=? ORDER BY fingerprint, captured_at').all(eventId, showDate)
    : db.prepare('SELECT * FROM listings WHERE event_id=? ORDER BY fingerprint, captured_at').all(eventId))
  const groups = new Map()
  for (const l of all) {
    if (!groups.has(l.fingerprint)) {
      groups.set(l.fingerprint, {
        fingerprint: l.fingerprint,
        seller_label: l.seller_label, show_date: l.show_date, section_type: l.section_type,
        section: l.section, row_label: l.row_label, note: l.note,
        series: [],
      })
    }
    const g = groups.get(l.fingerprint)
    g.series.push({ captured_at: l.captured_at, price: l.price, status: l.status, upload_id: l.upload_id })
    g.latest = { price: l.price, status: l.status, captured_at: l.captured_at, upload_id: l.upload_id }
  }
  res.json({ tracks: [...groups.values()] })
})

// 某 event 已入库的日期列表（供前端日期筛选）
app.get('/api/show-dates', (req, res) => {
  const eventId = Number(req.query.event_id)
  if (!eventId) return res.status(400).json({ error: 'event_id 必填' })
  const rows = db.prepare(
    "SELECT DISTINCT show_date FROM listings WHERE event_id=? AND show_date IS NOT NULL AND show_date!='' ORDER BY show_date"
  ).all(eventId)
  res.json(rows.map((r) => r.show_date))
})

// upload 元信息（溯源查看）
app.get('/api/uploads/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM uploads WHERE id=?').get(Number(req.params.id))
  if (!u) return res.status(404).json({ error: 'not found' })
  res.json({ ...u, file_url: fileUrlOf(u) })
})

// ── 生产：单端口同时供前端静态文件（隧道只需暴露这一个端口）──
// 只有 dist 已构建时才挂；dev 期前端仍走 vite 5174 + /api 反代，不受影响。
const SERVE_STATIC = fs.existsSync(path.join(DIST, 'index.html'))
if (SERVE_STATIC) {
  app.use(express.static(DIST))
  // SPA 回退：非 /api 的 GET 一律交给前端路由
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(DIST, 'index.html')))
}

app.listen(PORT, () => {
  console.log(`\n🎫 抢票比价后端已启动 → http://localhost:${PORT}`)
  console.log(`   解析模型: ${config.PARSE_MODEL}`)
  console.log(`   百炼 Key: ${config.hasKey ? '已配置 ✓' : '未配置 ✗（请在 .env 填 BAILIAN_API_KEY）'}`)
  console.log(`   前端静态: ${SERVE_STATIC ? 'dist/ 已挂载（单端口模式）' : '未构建，dev 期请用 vite 5174'}`)
  console.log(`   口令网关: ${AUTH_ON ? '已启用 ✓' : '未启用（.env 设 APP_PASSCODE 后启用）'}\n`)
})
