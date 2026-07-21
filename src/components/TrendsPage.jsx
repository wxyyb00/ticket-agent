// 功能3 占位页：跨团价格波动规律。当前只埋数据，攒够历史后再上预测。
export default function TrendsPage({ event }) {
  return (
    <div className="card empty">
      <div className="big">🔮</div>
      <div className="section-title">波动规律 · Roadmap 功能</div>
      <div className="muted" style={{ maxWidth: 520, margin: '0 auto' }}>
        这里会像携程机票那样,基于跨团历史给出「现在下手 / 再等等」的建议。
        比如:"去年同期开的某韩团,在开场前两周内场普遍涨了约 15%,建议现在下手。"
        <br /><br />
        原理需要先攒够多场、多时间点的真实价格数据(你每次「上传报价」都在为它积累)。
        当前 <b>{event.artist}</b> 的数据还在积累,等跨场数据充足后这里会自动解锁。
      </div>
    </div>
  )
}
