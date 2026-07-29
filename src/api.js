// 与后端交互的薄封装。所有请求走同源 /api（vite 反代到 8788）。

// 口令网关未通过时后端返 401；抛一个可识别的错误，App 据此弹口令框。
export const AUTH_REQUIRED = 'AUTH_REQUIRED'

// 用户主动取消（AbortController）时抛这个，调用方据此区分"取消"和"真失败"
export const ABORTED = 'ABORTED'

async function jsonFetch(url, opts) {
  let resp
  try {
    resp = await fetch(url, opts)
  } catch (e) {
    if (e?.name === 'AbortError') { const a = new Error('已取消'); a.code = ABORTED; throw a }
    throw e
  }
  const text = await resp.text()
  let data
  try { data = text ? JSON.parse(text) : {} } catch { data = { error: text } }
  if (resp.status === 401 && data.error === 'auth') {
    const e = new Error('需要口令')
    e.code = AUTH_REQUIRED
    throw e
  }
  if (!resp.ok) throw new Error(data.error || `请求失败 (${resp.status})`)
  return data
}

export const getConfig = () => jsonFetch('/api/config')
export const login = (passcode) =>
  jsonFetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode }) })

export const listEvents = () => jsonFetch('/api/events')
export const createEvent = (body) =>
  jsonFetch('/api/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
// 编辑演唱会基本信息（概览页「编辑」）。只发要改的字段。
export const updateEvent = (id, body) =>
  jsonFetch(`/api/events/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
// 删整场（连带原价/报价/上传图/关注）。**不可逆、无备份**。响应带回删除后的 events 列表，省一个来回。
export const deleteEvent = (id) => jsonFetch(`/api/events/${id}`, { method: 'DELETE' })

// 海报解析（multipart，可多张）→ { poster_upload_id, poster_uploads, file_url, legend, tiers }
export const parsePoster = (files, eventId, eventContext = '') => {
  const fd = new FormData()
  const list = Array.isArray(files) ? files : [files]
  for (const f of list) fd.append('image', f)
  fd.append('event_id', String(eventId))
  if (eventContext) fd.append('eventContext', eventContext)
  return jsonFetch('/api/parse-poster', { method: 'POST', body: fd })
}
export const confirmTiers = (body) =>
  jsonFetch('/api/event-tiers/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
export const getTiers = (eventId) => jsonFetch(`/api/event-tiers?event_id=${eventId}`)
// 待核对原价（自动 seed 的 provisional 档）核对/改/删
export const reviewTiers = (event_id) =>
  jsonFetch('/api/event-tiers/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_id }) })
export const patchTier = (id, body) =>
  jsonFetch(`/api/event-tiers/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
export const deleteTier = (id) => jsonFetch(`/api/event-tiers/${id}`, { method: 'DELETE' })
export const addTier = (body) =>
  jsonFetch('/api/event-tiers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
export const getEventPosters = (eventId) => jsonFetch(`/api/event-posters?event_id=${eventId}`)

// 该 event 已有的表名列表（下拉选择用，挡脏表名）
export const getSellers = (eventId) => jsonFetch(`/api/sellers?event_id=${eventId}`)

// 报价截图校对海报原价 → { suggestions:[{section, quote_face, votes, tier_faces, kind, confident, multi_tier, evidence}] }
export const getFaceCheck = (eventId) => jsonFetch(`/api/face-check?event_id=${eventId}`)
export const applyFaceFix = (eventId, fixes) =>
  jsonFetch('/api/face-check/apply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_id: eventId, fixes }) })

// 解析截图（multipart）或文本（json）→ { upload_id, file_url, raw_text, seller_label, rows }
export const parseImage = (file, eventId, eventContext = '', signal) => {
  const fd = new FormData()
  fd.append('image', file)
  fd.append('event_id', String(eventId))
  if (eventContext) fd.append('eventContext', eventContext)
  return jsonFetch('/api/parse', { method: 'POST', body: fd, signal })
}
export const parseText = (text, eventId, eventContext = '', signal) =>
  jsonFetch('/api/parse', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, event_id: eventId, eventContext }), signal })

export const confirmListings = (body) =>
  jsonFetch('/api/listings/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// 上传历史 / 纠错
export const listUploads = (eventId) => jsonFetch(`/api/uploads?event_id=${eventId}`)
export const getUploadListings = (uploadId) => jsonFetch(`/api/uploads/${uploadId}/listings`)
export const patchListing = (id, body) =>
  jsonFetch(`/api/listings/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
export const deleteListing = (id) => jsonFetch(`/api/listings/${id}`, { method: 'DELETE' })
export const deleteUpload = (id) => jsonFetch(`/api/uploads/${id}`, { method: 'DELETE' })
export const patchUpload = (id, body) =>
  jsonFetch(`/api/uploads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// 关注 / 聚合追踪
export const getWatchlist = (eventId) => jsonFetch(`/api/watchlist?event_id=${eventId}`)
export const addWatch = (event_id, position_key) =>
  jsonFetch('/api/watchlist', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_id, position_key }) })
export const removeWatch = (event_id, position_key) =>
  jsonFetch('/api/watchlist', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_id, position_key }) })
export const watchTrack = (eventId) => jsonFetch(`/api/watch-track?event_id=${eventId}`)

// 位置聚合键（与后端 normalize.positionKey 保持一致）
export const positionKey = (l) => {
  const norm = (v) => String(v ?? '').trim().toUpperCase().replace(/\s+/g, '')
  const position = l.section_scope === 'face_tier_random' ? `FACE:${norm(l.face_price)}` : norm(l.section)
  return [norm(l.show_date), position, norm(l.row_label)].join('|')
}

export const rank = (body) =>
  jsonFetch('/api/rank', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export const track = (eventId, showDate) =>
  jsonFetch(`/api/track?event_id=${eventId}${showDate ? `&show_date=${encodeURIComponent(showDate)}` : ''}`)
export const getShowDates = (eventId) => jsonFetch(`/api/show-dates?event_id=${eventId}`)
export const getUpload = (id) => jsonFetch(`/api/uploads/${id}`)
