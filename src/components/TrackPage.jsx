import { useEffect, useState } from 'react'
import { watchTrack, removeWatch } from '../api.js'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import SourceViewer from './SourceViewer.jsx'
import SourceThumb from './SourceThumb.jsx'

// 每张表一根颜色。**按下标取色，不解析表名里的「粉/蓝/橙」**——
// 库里有三张不同的「蓝色表」，按颜色词上色会把它们涂成一个颜色，反而认不出是哪张。
const PALETTE = ['#7c3aed', '#2563eb', '#db2777', '#ea580c', '#059669', '#0891b2', '#ca8a04', '#9333ea']
const ENVELOPE = '#111'

// 价格追踪：只显示在「找位置」里⭐关注的位置。跨表聚合——
// 每张表一根 carry-forward 阶梯线（横着走=这段没更新、价格保持），
// 外加一根加粗「当前可买最低」包络线；每张表标注距上次报价多少天。
export default function TrackPage({ event }) {
  const [data, setData] = useState(null)
  const [err, setErr] = useState(null)
  const [src, setSrc] = useState(null)

  const load = () => { setData(null); watchTrack(event.id).then(setData).catch((e) => setErr(e.message)) }
  useEffect(() => { load() }, [event.id])

  async function unwatch(key) {
    try { await removeWatch(event.id, key); load() } catch (e) { setErr(e.message) }
  }

  if (err) return <div className="card"><div className="notice err">{err}</div></div>

  const positions = data?.positions || []

  return (
    <div>
      <div className="card">
        <h2>价格追踪 · {event.artist}</h2>
        <div className="muted">这里只显示你在「找位置」里点 ★ 关注的位置。每隔几天回「上传报价」传新表格（记得设报价日期），趋势线就会长出来。一张表在被它自己的新报价覆盖前，价格一直算有效。</div>
      </div>

      {!data && <div className="card"><span className="spin" /> 加载中…</div>}
      {data && positions.length === 0 && (
        <div className="card empty"><div className="big">⭐</div>还没关注任何位置。去「找位置」排序后，在心仪位置上点 ★ 就会出现在这里。</div>
      )}

      {positions.map((p) => <PositionCard key={p.position_key} p={p} onUnwatch={unwatch} onOpenSrc={setSrc} />)}

      {src && <SourceViewer uploadId={src.upload_id} excerpt={src.source_excerpt} bbox={src.source_bbox} onClose={() => setSrc(null)} />}
    </div>
  )
}

function PositionCard({ p, onUnwatch, onOpenSrc }) {
  const dates = p.dates || []
  const tables = p.tables || []
  const envelope = p.envelope || []
  const current = p.current
  const drop = p.drop

  // 宽表：每个日期一行，每张表一列 t{i}（价格）+ c{i}（是否 carried，喂给圆点判断），外加包络 env。
  const rows = dates.map((d, i) => {
    const row = { d: d.slice(5) }
    tables.forEach((t, ti) => {
      const pt = t.points[i]
      row[`t${ti}`] = pt ? pt.price : null
      row[`c${ti}`] = pt ? pt.carried : false
    })
    row.env = envelope[i]?.price ?? null
    row.envCarried = envelope[i]?.carried ?? false
    return row
  })

  return (
    <div className="card">
      <div className="row">
        <h2 style={{ fontSize: 16 }}>{p.meta.section_scope === 'face_tier_random' ? `票面档随机（${p.meta.face_price}档）` : p.meta.section} {p.meta.row_label ? `${p.meta.row_label}排` : ''}{p.meta.note ? ` · ${p.meta.note}` : ''}</h2>
        {p.meta.show_date && <span className="badge dim">{p.meta.show_date}</span>}
        {current
          ? <span className="badge good">当前可买最低 ¥{current.price}</span>
          : <span className="badge dim">暂无在售</span>}
        {current && <StaleBadge days={current.days_stale} seller={current.seller} />}
        {drop && drop.delta !== 0 && (
          <span className={`badge ${drop.delta < 0 ? 'good' : 'warn'}`}>{drop.delta < 0 ? '↓跳水' : '↑上涨'} {Math.abs(drop.delta)}</span>
        )}
        <div className="spacer" />
        <button className="btn sm ghost" title="取消关注" onClick={() => onUnwatch(p.position_key)}>★ 取消关注</button>
      </div>

      {dates.length > 1 ? (
        <div style={{ height: 200, marginTop: 12 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
              <XAxis dataKey="d" tick={{ fontSize: 12, fill: '#6b6685' }} />
              <YAxis tick={{ fontSize: 12, fill: '#6b6685' }} width={54} domain={['auto', 'auto']} />
              <Tooltip content={<TrackTooltip tables={tables} envelope={envelope} dates={dates} />} />
              {tables.map((t, ti) => (
                <Line key={ti} type="stepAfter" dataKey={`t${ti}`} stroke={PALETTE[ti % PALETTE.length]}
                  strokeWidth={1.75} connectNulls={false} isAnimationActive={false}
                  dot={realDot(`c${ti}`, PALETTE[ti % PALETTE.length])} activeDot={{ r: 4 }} />
              ))}
              {/* 加粗虚线包络 = 当前可买最低 */}
              <Line type="stepAfter" dataKey="env" stroke={ENVELOPE} strokeWidth={3.25}
                strokeDasharray="6 4" connectNulls={false} isAnimationActive={false}
                dot={realDot('envCarried', ENVELOPE)} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="muted" style={{ marginTop: 8 }}>
          {dates.length === 1 ? '只有一次报价，再传一批不同报价日期的表就能看到走势。' : '暂无在售报价。'}
        </div>
      )}

      {/* 自定义图例：手机上多根线挤一起看不清，这个列表才是主要信息载体。 */}
      <div className="track-legend">
        <div className="track-legend-row" style={{ fontWeight: 700, color: 'var(--text)' }}>
          <span className="track-legend-dot" style={{ background: ENVELOPE }} />
          <span className="track-legend-name">当前可买最低（包络线）</span>
          <span className="track-legend-price">{current ? `¥${current.price}` : '—'}</span>
          <span className="track-stale">{current ? staleText(current.days_stale) : ''}</span>
        </div>
        {tables.map((t, ti) => {
          const isCurrent = current && t.seller === current.seller
          return (
            <div key={ti} className="track-legend-row">
              <span className="track-legend-dot" style={{ background: PALETTE[ti % PALETTE.length] }} />
              <span className="track-legend-name">{t.seller}{isCurrent && <span className="badge good" style={{ marginLeft: 6 }}>最低</span>}</span>
              <span className="track-legend-price">
                {t.last_status === 'sold' || t.last_price == null
                  ? <span style={{ color: 'var(--bad)' }}>售罄</span>
                  : `¥${t.last_price}`}
              </span>
              <span className={`track-stale ${t.days_stale >= 7 ? 'stale-old' : ''}`}>{staleText(t.days_stale)}</span>
            </div>
          )
        })}
      </div>

      {/* 各表报价：一张表(卖家)一排，排内是这张表不同时间上传的图，按报价日期从左到右 */}
      <div className="section-title" style={{ marginTop: 14, marginBottom: 8 }}>各表报价 · 每张表一排、按时间</div>
      {groupBySeller(p.sources).map(([seller, list]) => (
        <div key={seller} className="track-table-row">
          <div className="track-table-name">{seller}</div>
          <div className="thumb-row">
            {list.map((so, i) => (
              <div key={i} className="thumb-cell" onClick={() => onOpenSrc(so)}>
                <SourceThumb fileUrl={so.file_url} bbox={so.source_bbox} width={140} height={40}
                  onClick={() => onOpenSrc(so)} fallbackText={so.source_excerpt} title="点击看来源截图" />
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  {so.quote_date || '—'} · {so.status === 'sold' ? <span style={{ color: 'var(--bad)' }}>售罄</span> : `¥${so.price}`}
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

// "3天前" / "今天" / "1天前"；null → 空。
function staleText(days) {
  if (days == null) return ''
  if (days <= 0) return '今天'
  return `${days}天前`
}

function StaleBadge({ days, seller }) {
  if (days == null) return null
  const cls = days >= 7 ? 'badge warn' : 'badge dim'
  return <span className={cls}>{staleText(days)}{seller ? ` · ${seller}` : ''}</span>
}

// 只在真实观测点画圆点；carried（推断延续的那段）不画，一眼区分「真有人报价」和「推断」。
function realDot(carriedKey, color) {
  return (props) => {
    const { cx, cy, payload } = props
    if (cx == null || cy == null || payload?.[carriedKey]) return null
    return <circle cx={cx} cy={cy} r={3.5} fill={color} stroke="#fff" strokeWidth={1} />
  }
}

function TrackTooltip({ active, payload, label, tables, envelope, dates }) {
  if (!active || !payload?.length) return null
  const i = dates.findIndex((d) => d.slice(5) === label)
  const env = envelope[i]
  return (
    <div className="card" style={{ padding: 8, fontSize: 12, boxShadow: '0 2px 8px rgba(0,0,0,.12)' }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>{label}</div>
      {env?.price != null && (
        <div style={{ fontWeight: 700 }}>最低 ¥{env.price} · {env.seller}{env.carried ? '（沿用）' : ''}</div>
      )}
      {tables.map((t, ti) => {
        const pt = t.points[i]
        if (!pt || pt.price == null) return null
        return <div key={ti} style={{ color: PALETTE[ti % PALETTE.length] }}>{t.seller}：¥{pt.price}{pt.carried ? '（沿用）' : ''}</div>
      })}
    </div>
  )
}

// 把一个位置的各条来源按「表(卖家)」分组：一张表一排，排内按报价日期升序（同一张表不同时间上传的图）。
function groupBySeller(sources) {
  const dk = (s) => s.quote_date || ''
  const m = new Map()
  for (const s of sources || []) {
    const k = s.seller_label || '未命名来源'
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(s)
  }
  for (const arr of m.values()) arr.sort((a, b) => String(dk(a)).localeCompare(String(dk(b))))
  return [...m.entries()]
}
