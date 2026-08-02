import { useEffect, useState } from 'react'
import { rank, getTiers, getShowDates, getWatchlist, addWatch, removeWatch, positionKey, getEventPosters } from '../api.js'
// 模式清单直接用后端那份（零依赖纯常量），避免前后端两套列表漂移
import { RANK_MODES, DEFAULT_RANK_MODE } from '../../server/lib/rank.mjs'
import SourceViewer from './SourceViewer.jsx'
import SourceThumb from './SourceThumb.jsx'
import WishPool from './WishPool.jsx'

// 找位置：日期 + 分层偏好(分区代码) + 预算 → 排序 → 最优卡片(含加价倍数) + 榜单 + 溯源。
export default function RankPage({ event }) {
  // 许愿池：数组顺序 = 优先级（index 0 = 最想要），后端 rankListings 就是这么消费的
  const [tiers, setTiers] = useState([])
  const [mode, setMode] = useState(DEFAULT_RANK_MODE)   // 排序方式：性价比 / 前排 / 贴舞台
  const [posters, setPosters] = useState([])   // 座位图/官方海报，挑位置时对照看
  const [showMap, setShowMap] = useState(false)
  const [zoom, setZoom] = useState(null)
  const [budget, setBudget] = useState('')
  const [showDate, setShowDate] = useState('')
  const [dates, setDates] = useState([])
  const [sections, setSections] = useState([])
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)
  const [src, setSrc] = useState(null)
  const [watched, setWatched] = useState(new Set())

  useEffect(() => {
    setResult(null)
    getTiers(event.id).then(setSections).catch(() => setSections([]))
    // 默认「全部日期」：别默认选第一个日期——多日期的场里，第一个日期未必有你想选的区，
    // 会出现「选了区却零结果」的假象（尤其老数据里同一天日期字符串还不统一时）。
    getShowDates(event.id).then((ds) => { setDates(ds); setShowDate('') }).catch(() => setDates([]))
    getWatchlist(event.id).then((ks) => setWatched(new Set(ks))).catch(() => setWatched(new Set()))
    getEventPosters(event.id).then(setPosters).catch(() => setPosters([]))
  }, [event.id])

  async function toggleWatch(r) {
    const key = positionKey(r)
    const next = new Set(watched)
    try {
      if (watched.has(key)) { await removeWatch(event.id, key); next.delete(key) }
      else { await addWatch(event.id, key); next.add(key) }
      setWatched(next)
    } catch (e) { setErr(e.message) }
  }
  const StarBtn = ({ r, light }) => {
    const on = watched.has(positionKey(r))
    return (
      <button className="star-btn" title={on ? '已关注（取消）' : '加入价格追踪'}
        style={light ? { color: '#fff' } : undefined} onClick={() => toggleWatch(r)}>
        {on ? '★' : '☆'}
      </button>
    )
  }

  async function run() {
    setBusy(true); setErr(null)
    try {
      // 只提交填了区的档：空档在后端 matchTier 里所有维度通配 = 匹配一切，
      // 排在前面会把全部挂单吃进第1志愿，让排序失去意义。
      const cleanTiers = tiers
        .filter((t) => String(t.section || '').trim())
        .map((t) => ({
          section: t.section.trim(),
          row_max: t.row_max ? Number(t.row_max) : undefined,
        }))
      const r = await rank({ event_id: event.id, budget: budget ? Number(budget) : null, tiers: cleanTiers, show_date: showDate || null, mode })
      setResult(r)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }

  // 换排序方式 → 立刻重排。排序是纯 SQL + 纯函数（不调模型），一次几毫秒，
  // 让用户点一下就看到变化，才谈得上"一眼看懂这三个按钮是干嘛的"。
  // 只在已经有榜单时触发，避免一进页面就空跑。
  const hasResult = Boolean(result)
  useEffect(() => { if (hasResult) run() }, [mode])

  const sectionOptions = [...new Set(sections.map((s) => s.section).filter(Boolean))]
  // 把原价基准按「票种/类型 + 原价」归组，许愿池可一键把一整档的所有区加进去（省得一个个选）。
  const tierGroups = groupTiers(sections)

  return (
    <div>
      <div className="card">
        <h2>找位置 · {event.artist}</h2>
        <div className="muted">把想要的区丢进许愿池（越靠前越想要），设个预算，就能出榜单。</div>

        {/* 座位图：挑位置时得对着图看分区在哪。默认折叠，手机上别把结果挤下去。 */}
        {posters.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <button className="btn sm" onClick={() => setShowMap(!showMap)}>
              🗺 座位图{showMap ? ' ▲' : ` ▼（${posters.length} 张）`}
            </button>
            {showMap && (
              <div className="thumb-row" style={{ marginTop: 10 }}>
                {posters.map((p) => (
                  <img key={p.id} className="poster-thumb thumb-240" src={p.file_url} alt="座位图"
                    onClick={() => setZoom(p.file_url)} />
                ))}
              </div>
            )}
            {showMap && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>🔍 点图放大</div>}
          </div>
        )}

        <div style={{ marginTop: 16 }}>
          <div className="section-title">🪄 许愿池 <span className="muted" style={{ fontWeight: 400 }}>· 越靠前越想要，拖动换顺序</span></div>
          <WishPool value={tiers} onChange={setTiers} options={sectionOptions} groups={tierGroups} />
          <div className="muted" style={{ marginTop: 8, fontSize: 12 }}
            title="A、B…Z、AA、AB…BA 依次往后，和表格列号一个规则">
            字母排也能用「排数上限」筛 ⓘ
          </div>
        </div>

        <div className="row" style={{ marginTop: 18, alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
          {dates.length > 0 && (
            <label className="field" style={{ maxWidth: 170 }}>场次日期
              <select className="inp" value={showDate} onChange={(e) => setShowDate(e.target.value)}>
                <option value="">全部日期</option>
                {dates.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </label>
          )}
          <label className="field" style={{ maxWidth: 180 }}>预算上限（元 CNY）
            <input className="inp" type="number" value={budget} onChange={(e) => setBudget(e.target.value)} placeholder="如 20000" />
          </label>
          <div className="spacer" />
          <button className="btn primary" onClick={run} disabled={busy} style={{ alignSelf: 'flex-end' }}>
            {busy ? <span className="spin" /> : '🔍 找最优位置'}
          </button>
        </div>
        {err && <div className="notice err" style={{ marginTop: 12 }}>{err}</div>}
      </div>

      {result && result.top && (
        <div className="card best">
          <div className="muted">🏆 性价比最优（{result.top.matched_tier_label}）{result.top.show_date ? ` · ${result.top.show_date}` : ''}</div>
          <div className="seat">{fmtSection(result.top)} {fmtRow(result.top)}{result.top.note ? ` · ${result.top.note}` : ''}</div>
          <div className="price">¥{result.top.price}</div>
          <div className="row" style={{ alignItems: 'center', gap: 12, marginTop: 10 }}>
            <SourceThumb fileUrl={result.top.file_url} bbox={result.top.source_bbox} width={180} height={44}
              onClick={() => setSrc(result.top)} fallbackText={result.top.source_excerpt} title="点击看来源截图" />
            <div className="chips" style={{ marginTop: 0 }}>
              {result.top.markup && <span className="chip">加价 {result.top.markup}× （原价≈¥{result.top.face_cny}）</span>}
              {result.top.seller_label && <span className="chip">{result.top.seller_label}</span>}
              <StarBtn r={result.top} light />
            </div>
          </div>
        </div>
      )}

      {result && (
        <div className="card">
          <div className="row">
            <h2>完整榜单</h2>
            <div className="spacer" />
            <span className="muted">
              命中 {result.counts.matchedWithinBudget} 条（共 {result.counts.total} 个位置）
              {result.counts.matchedOverBudget > 0 && ` · 另有 ${result.counts.matchedOverBudget} 条超预算`}
            </span>
          </div>
          {/* 排序方式贴着榜单放：它回答的是「这张表凭什么这么排」，属于结果不属于设置。
              切换即时重排（纯 SQL+纯函数，不调模型），不用再点一次「找最优位置」。 */}
          <div className="sortbar">
            <span className="sortbar-label">排序方式</span>
            <div className="segmented">
              {RANK_MODES.map((m) => (
                <button key={m.id} className={`seg ${mode === m.id ? 'on' : ''}`}
                  disabled={busy} onClick={() => setMode(m.id)}>{m.label}</button>
              ))}
            </div>
            <span className="sortbar-hint">{RANK_MODES.find((m) => m.id === mode)?.hint}</span>
          </div>
          {result.ranked.length === 0 ? (
            <div className="empty">预算内没有符合偏好的位置。放宽偏好/提高预算，或先去「上传报价」录入更多表格。</div>
          ) : (
            <div className="table-scroll">
              <table className="grid">
                <thead><tr><th></th><th>来源截图</th><th>优先级</th>{dates.length > 0 && <th>日期</th>}<th>位置</th><th>售价¥</th>{result.hasFaceValue && <th>原价≈¥</th>}{result.hasFaceValue && <th>加价</th>}<th>备注 / 位置线索</th></tr></thead>
                <tbody>
                  {result.ranked.map((r) => (
                    <tr key={r.id}>
                      <td><StarBtn r={r} /></td>
                      <td><SourceThumb fileUrl={r.file_url} bbox={r.source_bbox} width={150} height={40} onClick={() => setSrc(r)} fallbackText={r.source_excerpt} title="点击看来源截图" /></td>
                      <td><span className="badge accent">{r.matched_tier_label}</span></td>
                      {dates.length > 0 && <td className="muted">{r.show_date || '—'}</td>}
                      <td><b>{fmtSection(r)}</b> {fmtRow(r)}</td>
                      <td><b>¥{r.price}</b></td>
                      {result.hasFaceValue && <td className="muted">{r.face_cny ? `¥${r.face_cny}` : '—'}</td>}
                      {result.hasFaceValue && <td>{r.markup ? <span className={`badge ${r.markup >= 4 ? 'bad' : r.markup >= 2.5 ? 'warn' : 'good'}`}>{r.markup}×</span> : '—'}</td>}
                      <td className="muted">
                        {r.note || '—'}
                        {/* 系统凭什么这么排，要让用户一眼能看见并否决 —— 尤其「反贴」只是惯例不是铁律 */}
                        {(r.seat_labels || []).map((l) => (
                          <span key={l} className={`badge ${l.includes('反贴') ? 'warn' : l.includes('⚠️') ? 'warn' : 'accent'}`}
                            style={{ marginLeft: 4 }}>{l}</span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {result.overBudget?.length > 0 && (
            <>
              <div className="section-title" style={{ marginTop: 20 }}>超预算但符合偏好（参考 / 加预算）</div>
              <div className="table-scroll">
                <table className="grid">
                  <tbody>
                    {result.overBudget.map((r) => (
                      <tr key={r.id}>
                        <td><span className="badge dim">{r.matched_tier_label}</span></td>
                        <td><b>{fmtSection(r)}</b> {fmtRow(r)}</td>
                        <td><b>¥{r.price}</b></td>
                        <td>{r.markup ? <span className="badge warn">{r.markup}×</span> : ''}</td>
                        <td className="muted">{r.note || ''}</td>
                        <td><button className="src-link" onClick={() => setSrc(r)}>🔎</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {zoom && (
        <div className="zoom-overlay" onClick={() => setZoom(null)}><img src={zoom} alt="座位图放大" /></div>
      )}
      {src && <SourceViewer uploadId={src.upload_id} excerpt={src.source_excerpt} bbox={src.source_bbox} onClose={() => setSrc(null)} />}
    </div>
  )
}

function fmtRow(r) {
  return r.row_label ? `${r.row_label}排` : ''
}


function fmtSection(r) {
  if (r.section_scope !== 'face_tier_random') return r.section
  const candidates = r.section_candidates || []
  return `票面档随机${candidates.length ? `（${candidates.join('/')}）` : ''}`
}
// 把 event_tiers 行按「票种名(或类型) + 原价」归组，每组含该档覆盖的所有区。
// 供许愿池「一键加整档」用。按原价从高到低排（贵的通常更想坐，排前面）。
export function groupTiers(tiers) {
  const m = new Map()
  for (const s of tiers || []) {
    if (!s.section) continue
    const name = s.tier_name || s.section_type || ''
    const price = s.face_price ?? null
    const key = `${name}|${price ?? ''}`
    let g = m.get(key)
    if (!g) { g = { name, price, sections: [] }; m.set(key, g) }
    if (!g.sections.includes(s.section)) g.sections.push(s.section)
  }
  return [...m.values()].sort((a, b) => (b.price ?? -1) - (a.price ?? -1))
}
