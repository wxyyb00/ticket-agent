# CLAUDE.md — ticket-agent 编码 agent 指令

演唱会黄牛票**比价 / 追踪 / 溯源** agent:把不同票务发来的座位报价(截图/文本)解析成结构化数据,
按分层偏好+预算找性价比最优,跨批次追踪价格波动,每个结论可溯源回原图/原文。
产品与技术细节看 `README.md`;本文件只讲**怎么上手、边界、验证**。

## 启动流程 / Startup Workflow(写码前 · Before writing code)

1. `pwd` 确认在项目根目录(有 `package.json` 和本文件的那层)
2. 完整读本文件
3. 读 `README.md`(功能/技术栈/目录)
4. 跑 `./init.sh` 验证环境健康(Node 版本 + 依赖 + `npm test`)
5. 若存在则读 `feature_list.json`(特性状态)+ `progress.md`(上次进度)——
   这两个和 `session-handoff.md` 是**维护者本地的工作流文件**(已 gitignore,不随仓库分发);
   clone 下来没有它们属正常,以 git 历史为准即可。

## 工作规则 / Working Rules

- **一次一个特性 / One feature at a time**:从 `feature_list.json` 挑正好一个未完成特性;别并行铺开。
- **claim done 前必须真跑验证**(见下),别凭感觉说完成。
- **改完更新状态**:结束前更新 `progress.md` 和 `feature_list.json`(状态+证据)。
- **留在范围内 / Stay in scope**:不碰与当前特性无关的文件。
- **枚举/选项/映射改全,别复制粘贴(DRY)**:动某个枚举/下拉选项/字段映射前,先 `grep` 数清有几处副本;
  ≥2 处就**先抽成单一 export 常量再改**,让各处 import,绝不复制一份新的——复制的清单必然漂移。
  已落地:币种下拉 = `server/lib/eventinfo.mjs` 的 `CURRENCIES`(+`FX_DEFAULT`),`EventModal`/`EditEventModal` 都 import。
  ⚠️ 实测踩坑:加币种时只改了建场弹窗、把旧的 4 币种列表复制进了新建的编辑弹窗,用户实测才发现漏了 HKD/JPY 等。
  **新建同类组件时尤其别"照着老的复制一份"——老的可能正是没更新的那份。**
- **留干净状态 / clean restartable state**:下个会话能立即 `./init.sh`。

## 项目不变量(务必遵守 — 违反会破坏正确性或重踩已回退的坑)

- **币种**:黄牛表里**售价一律人民币 CNY**;**票面 face 是当地币种**(泰铢 THB / 韩元 KRW…)。
  加价倍数 = `售价 ÷ (face × face_fx_to_cny)`。别把 face 当人民币。
- **数据库**:用 **Node 24 内置 `node:sqlite`(`DatabaseSync`)**。**禁止**改用 `better-sqlite3`——
  本机 g++ 太老,native 编译(C++20)过不了。单文件 `data/ticket.db`。
- **LLM**:解析走**百炼 Qwen-VL**,经 `server/llm.mjs` 的 OpenAI 兼容转发(model 带 `bailian/` 前缀
  即路由到 `BAILIAN_*`,前缀剥掉再转发)。**不用 Claude API**。API Key 只留服务端,永不下发浏览器。
- **快照式 listings**:`listings` **只增不改**,每次上传新插入行 → 天然保留价格时间序列(功能②/③的地基)。
  别就地覆盖历史报价。
- **溯源是一等公民**:每条解析行必须带 `source_excerpt`(+图片给 `source_bbox` [x,y,w,h] 0~1 比例);
  每个结论(排序/追踪)都要能点回原图框选/原文高亮。
- **涉钱 human-in-loop**:解析结果入库后**可人工纠错**(走 `UploadEditor`)。别做静默自动改价/自动删。
- **模型返回的 section 必须过 `splitSections`**(`server/lib/normalize.mjs`),prompt 约束不可信。
  模型会把一个票种覆盖的多个区塞进一个字段(`"F2,F7"`、`"F1-F8"`),**实测 qwen-vl-max 和
  qwen3-vl-plus 都这样**。展开在**后端**做,别要求模型逐个枚举——
  ⚠️ 曾把 prompt 改成"必须展开成 N 条",TXT 那张 123 个区的海报直接把上游跑到
  `UND_ERR_HEADERS_TIMEOUT`(>300s);改回允许紧凑写法后 **20s** 跑完。
- **改 POSTER prompt 的输出契约后,必须重跑一次真实海报**确认输出单位和耗时都没坏
  (加 `tier_name` 那轮就是这么把"一个区一条"改成"一个票种一条"而没发现的)。
- **新增任何模型解析入口,必须同时接 sanity 检查**(`server/lib/validate.mjs`)。
  已有两个:`/api/parse` → `checkUploadSanity`、`/api/parse-poster` → `checkPosterSanity`。
  漏接的后果不是"少个提示",而是**脏数据静默入库**——feat-014 第一版只做了报价入口,
  结果无关图片能一路走到海报确认页,且 `fillEventInfoFromPoster` 会把错误海报上的
  场馆/日期写进当前场次。**有 blocking 警告时不许写任何库**。
- **删 event 必须走 `deleteEventCascade`**:`event_tiers`/`uploads`/`watchlist`/`listings` 四张表都
  `REFERENCES events(id)` 但**没有 ON DELETE CASCADE**,而 `foreign_keys=1` → 直接删父行会被外键拦住。
  顺序必须是 `listings → watchlist → event_tiers → uploads → events`(叶子到根),整体包事务。
  **别在别处手写这套 DELETE**,用 `server/lib/deleteEvent.mjs`。删除前会自动 dump JSON 到 `data/deleted/`。
- **聚合键**:跨表同位置聚合用 `positionKey`(`date|section|row`,**不含**卖家/价格/时间);
  `fingerprint` **含**卖家(用于同卖家跨批次追踪)。见 `server/lib/normalize.mjs` / `fingerprint.mjs`。
- **海报颜色→价格已知不完美**:两步 prompt(先抄图例色→价,再逐区判色)让**内场准、外圈看台偏色**。
  外圈修正的正道是**确认页多选批量改价**(`EventModal.jsx` 第三步)。
  ⚠️ **像素比色(让模型出 bbox + 后端解码图片按 RGB 最近邻匹配图例)已实测失败并回退**——
  根因是 **Qwen-VL 的 bbox 空间定位不准**(偏移约一个格),不是颜色数学。
  **没有更可靠的区块定位方案前,不要重试像素比色。**

## 验证命令(claim done 前必跑)

```bash
npm test          # vitest:后端纯函数(node 环境) + 前端组件(jsdom)—— 必须全绿,不打网络
npm run build     # vite 生产构建必须通过(前端改动后)
npm run dev       # 可选:起后端 8788 + 前端 5174,人工走查完整流(改交互/UI 时)
```

- 组件测试在 `src/test/`,文件头写 `/** @vitest-environment jsdom */` 切环境;
  后端纯函数在 `server/test/`,跑 node 环境。`vitest.config.js` **必须挂 `react()` 插件**,
  否则 `.jsx` 不被转换,报 `React is not defined`。
- **写完回归测试要反向验证**:把修复临时撤掉,确认测试真的变红,再恢复。
  通过的测试 ≠ 有效的测试。

- `npm test` 不需要 `BAILIAN_API_KEY`;只有真解析截图/海报才需要 `.env` 里的 key。
- 端到端验证解析质量需真调 Qwen-VL(约 60–120s/次),仅在动 `parse.mjs` prompt 时做。

## 关键文件地图

```
server/
  index.mjs         # Express + 全部 API(events / parse / parse-poster / rank / watch-track / uploads 纠错 …)
  parse.mjs         # Qwen-VL 解析截图/文本/海报 + 所有 prompt(强制溯源)
  llm.mjs           # 百炼 OpenAI 兼容转发(key 服务端)
  db.mjs            # node:sqlite 建表 + guarded ALTER
  lib/
    rank.mjs        # 核心排序:分层偏好 + 预算 → 性价比最优(纯函数,有单测)
    normalize.mjs   # 座位/日期/价格归一化 + positionKey(纯函数,有单测)
    fingerprint.mjs # 跨批次同位置追踪键,含卖家(纯函数,有单测)
  test/             # vitest 单测
src/
  App.jsx  api.js
  components/        # EventModal(建场+海报确认) UploadPage UploadEditor(纠错)
                    # RankPage(找位置) TrackPage(追踪) TrendsPage(占位)
                    # SourceViewer(溯源弹窗) SourceThumb(行缩略图)
```

## 完成定义 / Definition of Done(DoD)

一个特性 done only when 以下全部为真:
- [ ] 目标行为已实现
- [ ] 相关验证**真的跑了**(`npm test` 绿;动前端则 `npm run build` 过;必要时人工走查)
- [ ] 证据记进 `feature_list.json`(`evidence`)或 `progress.md`
- [ ] 仓库仍能从标准启动路径(`./init.sh`)重启

## 结束会话例程 / End of Session

1. 提交改动(git commit,信息说清做了什么);维护者本地另有 `progress.md`/`feature_list.json` 时一并更新
2. 记下未解决的风险或阻塞
3. 留下能立即 `./init.sh` 的干净状态(如临时清了 `data/ticket.db`,说明白)

## 升级求助

- 架构决策 → 查 `README.md`,否则问用户
- 需求不清 → 查 `feature_list.json` 的 description/DoD,否则问用户
- 测试反复挂 → 更新 `progress.md`,标记待人工介入
- 范围模糊 → 重读 `feature_list.json` 的当前特性边界
