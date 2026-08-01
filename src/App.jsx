import { useEffect, useState } from 'react'
import { getConfig, listEvents } from './api.js'
import Gate from './components/Gate.jsx'
import EventModal from './components/EventModal.jsx'
import InfoPage from './components/InfoPage.jsx'
import UploadPage from './components/UploadPage.jsx'
import RankPage from './components/RankPage.jsx'
import TrackPage from './components/TrackPage.jsx'
import TrendsPage from './components/TrendsPage.jsx'

const TABS = [
  { key: 'info', label: '概览' },
  { key: 'upload', label: '上传报价' },
  { key: 'rank', label: '找位置' },
  { key: 'track', label: '价格追踪' },
  { key: 'trends', label: '波动规律' },
]

export default function App() {
  const [config, setConfig] = useState(null)
  const [events, setEvents] = useState([])
  const [eventId, setEventId] = useState(null)
  const [tab, setTab] = useState('upload')
  const [showEventModal, setShowEventModal] = useState(false)
  const [needAuth, setNeedAuth] = useState(false)
  const [deletedNote, setDeletedNote] = useState(null)

  const reloadEvents = () =>
    listEvents().then((evs) => {
      setEvents(evs)
      setEventId((cur) => cur ?? (evs[0]?.id ?? null))
      return evs
    })

  const boot = () => {
    getConfig()
      .then((c) => { setConfig(c); setNeedAuth(!!c.authRequired); return c })
      .catch(() => setConfig({ hasKey: false }))
    reloadEvents().catch(() => {})
  }
  useEffect(boot, [])

  const currentEvent = events.find((e) => e.id === eventId) || null

  // 口令网关：后端设了 APP_PASSCODE 且当前未通过 → 只显示口令框
  if (needAuth) return <Gate onPass={() => { setNeedAuth(false); boot() }} />

  return (
    <div>
      <div className="topbar">
        <div className="topbar-inner">
          <div className="brand"><span className="logo">🎫</span> 抢票比价</div>
          <div className="event-select">
            <select className="picker" value={eventId ?? ''} onChange={(e) => setEventId(Number(e.target.value) || null)}>
              {!eventId && <option value="">{events.length === 0 ? '还没有演唱会' : '请选择演唱会'}</option>}
              {events.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.artist}{e.city ? ` · ${e.city}` : ''}{e.show_dates ? ` · ${e.show_dates}` : ''}
                </option>
              ))}
            </select>
            <button className="btn sm" onClick={() => setShowEventModal(true)}>＋ 新建演唱会</button>
          </div>
          <div className="spacer" />
          <div className="tabs main-nav">
            {TABS.map((t) => (
              <button key={t.key} className={`tab ${tab === t.key ? 'active' : ''}`}
                disabled={!eventId} onClick={() => setTab(t.key)}>{t.label}</button>
            ))}
          </div>
        </div>
      </div>

      <div className="app">
        {deletedNote && (
          <div className="notice info">
            🗑 {deletedNote}
            <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={() => setDeletedNote(null)}>知道了</button>
          </div>
        )}
        {config && !config.hasKey && (
          <div className="notice warn">
            ⚠️ 后端未配置百炼 API Key（<code>BAILIAN_API_KEY</code>），<b>截图/海报的智能解析不可用</b>。
            你仍可用「粘贴文本」手动录入并使用全部排序/追踪功能。填好 <code>.env</code> 重启 server 即可解锁解析。
          </div>
        )}

        {!eventId ? (
          <div className="card empty">
            <div className="big">🎤</div>
            <div className="section-title">三步开始比价</div>
            <div className="onboard-steps">
              <div className="onboard-step"><b>① 建演唱会</b><span className="muted">顺手传官方购票海报，自动读出各区原价——有原价才能算加价倍数。</span></div>
              <div className="onboard-step"><b>② 传黄牛报价</b><span className="muted">把票务发来的座位报价截图/文本扔进「上传报价」，自动解析入库；识别错了点缩略图就能改。</span></div>
              <div className="onboard-step"><b>③ 比价 · 追踪 · 溯源</b><span className="muted">「找位置」按你的分层偏好和预算排出性价比；看中的位置点 ★，价格波动在「追踪」里一目了然，每个数字都能点回原图。</span></div>
            </div>
            <button className="btn primary" style={{ marginTop: 16 }} onClick={() => setShowEventModal(true)}>＋ 新建演唱会</button>
          </div>
        ) : (
          <>
            {tab === 'info' && (
              <InfoPage key={currentEvent.id} event={currentEvent} hasKey={config?.hasKey} onDeleted={(deletedId, r) => {
                // 手机走隧道每个来回 0.6~5s，所以直接用 DELETE 响应带回的列表，不再 listEvents()
                const evs = r.events ?? events.filter((e) => e.id !== deletedId)
                setEvents(evs)
                // 删除成功后回到未选场首页，不要静默切到另一场让用户误以为没删掉。
                if (deletedId === eventId) {
                  setEventId(null)
                  setTab('upload')
                  window.scrollTo?.(0, 0)
                }
                setDeletedNote(`已删除「${r.artist}」：${r.deleted.listings} 条报价、${r.deleted.uploads} 张上传、${r.deleted.tiers} 条原价基准。`)
              }} onUpdated={() => reloadEvents()} />
            )}
            {/* key=event.id：每场一个独立 UploadPage 实例，解析中(busy/progress)的状态不会串到别场 */}
            <div style={{ display: tab === 'upload' ? 'block' : 'none' }} aria-hidden={tab !== 'upload'}>
              <UploadPage key={currentEvent.id} event={currentEvent} hasKey={config?.hasKey} />
            </div>
            {/* ⚠️ key=event.id：许愿池/预算/榜单都是**这一场专属**的状态。不给 key 的话切场时
                React 会复用同一个实例 → 上一场选的区还留在许愿池里，用户得手动刷新（实测踩过）。
                TrackPage 的 data 靠 useEffect([event.id]) 重拉，但一并给 key 更省心。 */}
            {tab === 'rank' && <RankPage key={currentEvent.id} event={currentEvent} />}
            {tab === 'track' && <TrackPage key={currentEvent.id} event={currentEvent} />}
            {tab === 'trends' && <TrendsPage event={currentEvent} />}
          </>
        )}
      </div>

      {showEventModal && (
        <EventModal
          onClose={() => setShowEventModal(false)}
          onCreated={async (newId) => { await reloadEvents(); if (newId) setEventId(newId) }}
        />
      )}
    </div>
  )
}
