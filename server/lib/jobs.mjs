// 后台解析任务的极简登记簿。
//
// 为什么需要：海报解析实测 85s(qwen) ~ 554s(豆包)。同步等待意味着用户被卡住几分钟
// 什么都干不了，而且任何托管平台的请求超时都会成为硬约束。改成「提交即返回任务号，
// 后台慢慢解析，前端轮询」之后，用户能照常去传报价表，部署平台也不再受长请求限制。
//
// 刻意保持在内存里、不落库：
//   - 任务是**瞬态**的，结果一旦被确认就写进 event_tiers，登记簿本身没有长期价值
//   - 落库要加表、加迁移，而进程重启后未完成的任务无论如何都得重来
//   ⚠️ 代价：server 重启会丢掉进行中的任务。但海报图已经落盘（uploads 行还在），
//     用户重新解析即可，不会丢数据。

// 结果保留多久（够用户看到并确认；到点清掉免得内存无限涨）
const DEFAULT_TTL_MS = 60 * 60 * 1000

export function createJobStore({ ttlMs = DEFAULT_TTL_MS } = {}) {
  const jobs = new Map()
  let seq = 0

  const sweep = (now) => {
    for (const [id, j] of jobs) {
      if (j.settled_at && now - j.settled_at > ttlMs) jobs.delete(id)
    }
  }

  const publicView = (j) => ({
    id: j.id,
    kind: j.kind,
    event_id: j.event_id,
    status: j.status,
    created_at: j.created_at,
    // meta 里放「结果还没出来时前端就需要的东西」，例如海报缩略图 —— 切页面回来
    // 要能立刻把图摆回去，不能干等解析完。
    meta: j.meta || {},
    ...(j.status === 'done' ? { result: j.result } : {}),
    ...(j.status === 'failed' ? { error: j.error, raw: j.raw } : {}),
  })

  return {
    // 建一个 pending 任务，立刻返回给前端做轮询。
    create({ kind, event_id, meta = {} }, now = Date.now()) {
      sweep(now)
      const id = `${now.toString(36)}-${++seq}`
      const job = { id, kind, event_id, meta, status: 'pending', created_at: now, settled_at: null }
      jobs.set(id, job)
      return publicView(job)
    },

    succeed(id, result, now = Date.now()) {
      const j = jobs.get(id)
      if (!j || j.status !== 'pending') return null   // 已结算/已清掉：忽略，别覆盖
      j.status = 'done'; j.result = result; j.settled_at = now
      return publicView(j)
    },

    fail(id, error, raw = undefined, now = Date.now()) {
      const j = jobs.get(id)
      if (!j || j.status !== 'pending') return null
      j.status = 'failed'; j.error = String(error?.message || error); j.raw = raw; j.settled_at = now
      return publicView(j)
    },

    // 用户点「取消解析」。模型那边停不掉（请求已发出），但我们标记之后
    // 后台拿到结果时会**丢弃**并清掉已落盘的 upload 行——避免留下 0 报价的空记录。
    cancel(id, now = Date.now()) {
      const j = jobs.get(id)
      if (!j || j.status !== 'pending') return null
      j.status = 'cancelled'; j.settled_at = now
      return publicView(j)
    },

    // 后台任务结算前自查：用户是不是已经取消了。
    isCancelled(id) {
      return jobs.get(id)?.status === 'cancelled'
    },

    // 领取结果的**一次性令牌**。入库由前端拿到结果后发起，而结果可以被两条路取到：
    //   ① 当次轮询；② 切场/刷新后重新挂载时的「捡回未入库任务」。
    // 两条路都跑一遍就会**重复入库同一张表的报价**（listings 只增不改，重复了很难收拾）。
    // 所以入库前必须先 claim，只有第一个拿到 true 的才允许写库。
    claim(id) {
      const j = jobs.get(id)
      if (!j || j.status !== 'done' || j.claimed) return false
      j.claimed = true
      return true
    },

    get(id, now = Date.now()) {
      sweep(now)
      const j = jobs.get(id)
      return j ? publicView(j) : null
    },

    // 供前端「离开又回来」时捡回任务（按场次筛，最新在前）。
    listByEvent(event_id, now = Date.now()) {
      sweep(now)
      return [...jobs.values()]
        .filter((j) => Number(j.event_id) === Number(event_id))
        .sort((a, b) => b.created_at - a.created_at)
        .map(publicView)
    },

    size() { return jobs.size },
  }
}
