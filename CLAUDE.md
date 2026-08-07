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
  已落地的单一事实源(改这些行为时改这一处,别在组件里复制):
  - 币种下拉 = `server/lib/eventinfo.mjs` 的 `CURRENCIES`(+`FX_DEFAULT`),`EventModal`/`EditEventModal` 都 import
  - 指针拖拽 = `src/lib/usePointerDrag.js`,`PosterPanel`/`UploadPage`/`InfoPage` 三处共用
  - **票价档位编辑 = `src/components/TierEditor.jsx`**,海报首次确认(`PosterPanel`)和概览页
    「✎ 校对档位」(`InfoPage`)**共用同一套交互**。⚠️ 别再给「校对」单独写一套:
    用户脑子里只有「这个区应该是哪个价」,按数据来路(海报解析 / 报价表自动 seed / 手动)
    分裂成三种操作正是上一版被吐槽「太复杂」的原因。DB 档位 ↔ 编辑器档桶的转换
    (`tiersToBuckets`/`bucketsToTiers`)也在该文件,是纯函数
  - 任务轮询 = `src/lib/pollParseJob.js`,`useParseJob`(海报,声明式)和 `api.js` 的
    `parseImageJob`/`parseTextJob`(上传页,顺序批量要 await)都走它
  - 进度条预计耗时/百分比 = `src/lib/parseProgress.js` 的 `ETA_SECONDS`/`progressPct`,
    `ParseProgress.jsx` 是唯一展示组件。**换模型后要同步更新 `ETA_SECONDS`**,否则进度条明显不准。
  ⚠️ 实测踩坑:加币种时只改了建场弹窗、把旧的 4 币种列表复制进了新建的编辑弹窗,用户实测才发现漏了 HKD/JPY 等。
  **新建同类组件时尤其别"照着老的复制一份"——老的可能正是没更新的那份。**
- **留干净状态 / clean restartable state**:下个会话能立即 `./init.sh`。

## 项目不变量(务必遵守 — 违反会破坏正确性或重踩已回退的坑)

- **币种**:黄牛表里**售价一律人民币 CNY**;**票面 face 是当地币种**(泰铢 THB / 韩元 KRW…)。
  加价倍数 = `售价 ÷ (face × face_fx_to_cny)`。别把 face 当人民币。
- **数据库**:用 **Node 24 内置 `node:sqlite`(`DatabaseSync`)**。**禁止**改用 `better-sqlite3`——
  本机 g++ 太老,native 编译(C++20)过不了。单文件 `data/ticket.db`。
- **LLM**:`server/llm.mjs` 是**厂商无关**转发,model 带前缀即路由到对应上游(前缀剥掉再转发):
  `bailian/`→百炼、`ark/`→火山方舟(豆包)、`kimi/`、`glm/`。**不用 Claude API**。
  Key 只留服务端,永不下发浏览器。当前分工(2026-08-01,依据见下「模型选型」):
  **海报 `POSTER_MODEL=ark/ep-*`(豆包)**、**报价表 `PARSE_MODEL=bailian/qwen3-vl-flash-2026-01-22`**。
- **别用 Node 内置 `fetch` 调模型**:内置 fetch 的 undici 默认 `headersTimeout=300s`,
  而视觉解析是**非流式长请求**(响应头要等整段生成完),海报 400~550s → 还在正常生成就被
  **客户端**掐断成 `UND_ERR_HEADERS_TIMEOUT`,极易误判成「模型解析失败」(实测坑过一整轮模型对比)。
  `llm.mjs` 已改用 `undici` 自建 dispatcher 关掉这两个超时 + 显式 `LLM_TIMEOUT_MS`(默认 900s)。
- **`PARSE_MAX_TOKENS` 默认 16000,别往回调**。⚠️ 早前记的「qwen 输出硬上限 2048、设更大会被 clamp」
  **已被实测证伪**:一张 102 行密表在上限 4000 时 qwen-vl-max 只读 36 行、豆包 35 行(全 partial);
  抬到 16000 后 qwen3-vl-flash **102/102**(184s)、豆包 102/102(401s)。长表截断的根因一直是这个默认值。
- **解析是后台异步任务,不是同步请求**:`POST /api/parse` 与 `/api/parse-poster` 只落盘存图并
  **立刻 202 返回 `job_id`**(实测 18~24ms),后台跑模型,前端轮询 `GET /api/parse-jobs/:id`。
  登记簿 `server/lib/jobs.mjs` 在**内存**(重启丢进行中任务,图已落盘可重解析)。
  取消走 `DELETE /api/parse-jobs/:id` → 后台自查 `isCancelled` 丢弃结果并清掉 upload 行
  (不清会在上传历史里留 0 报价的空记录)。**别改回同步**——同步会让任何托管平台的请求超时成为硬约束。
  ⚠️ 海报的 `isCancelled` 必须判在 `fillEventInfoFromPoster` **之前**:那一步会把海报读到的
  场馆/日期写进 `events`,取消了还写=用一张用户已经不要的图改了这场的基本信息。
- **⚠️ 异步化带来的两个必须守住的点(实测踩过,`listings` 只增不改 → 出错很难收拾)**:
  1. **入库不能只依赖前端还活着**。报价入库是「前端轮询拿到结果 → 调 `confirmListings`」,
     而**图片在提交那一刻就已落盘**。前端一断(切演唱会=`UploadPage` 按 `event.id` key 被卸载、
     刷新、关标签),服务端任务照跑完却没人取结果 → 库里留下 0 报价、无卖家名的**孤儿上传**
     (界面上表现为「未命名来源」)。所以 `UploadPage` 挂载时必须 `recoverJobs()`:
     查 `GET /api/parse-jobs?event_id=` 把「done 但没人入库」的补进来。
     孤儿行还要**单独标成「⚠️ 解析未完成(无报价)」**,别让它伪装成一个正常来源混进比价。
     ⚠️ **`pending` 的任务也必须接手**(不只是 `done`):切到别的演唱会再回来时,进行中的那张
     既没有进度条、又因为 0 报价被标成「解析未完成」→ 用户会以为解析被中断了(实测误判过)。
     正在跑的要标「⏳ 正在解析中」并接上进度条。
     ⚠️ 清理孤儿时要排除**任何任务引用到的** upload(不只是 pending 的):`done` 的可能正被
     另一个实例入库中,删了就是把用户刚解析好的东西抹掉。
     **海报同理**:`PosterPanel` 挂载时也要捡回(pending→接上进度、done 未消费→摆出确认界面),
     否则用户切个页面回来会觉得"解析凭空消失了"。是否已消费用 `claim` 判,免得每次回页面又弹一遍。
  2. **入库前必须先 `POST /api/parse-jobs/:id/claim`**。结果有两条路能拿到(当次轮询 / 事后捡回),
     两条都跑就会把同一张表的报价**重复入库**。claim 是一次性令牌。
     ⚠️ **失败方向要选对**:只有服务端**明确**回 `ok:false` 才跳过入库;claim **请求本身失败**
     (网络抖动、后端版本旧还没这个路由…)一律**放行**。重复入库看得见、可删;
     误跳过是**静默丢掉用户刚解析好的整张表**。实测踩过:改完后端忘了重启,
     claim 路由 404 → 每张表都被判成"已入库" → 全变成 0 报价的孤儿。
  3. **解析没走完就断了的图不要留在库里**。结果还在(1 小时内、server 没重启)就补入库;
     结果没了就**删掉那条 upload 并在页面上说明「解析没走完，请重传」**——
     用户要的是"告诉我没成功"，不是在上传历史里看见一条空记录。
     ⚠️ 清理时必须排除**还在 pending** 的任务对应的 upload(靠 `job.meta.upload_id`),否则会把正在解析的图删掉。
  （残留限制:任务簿在内存、结果保留 1 小时 → 捡回只在 server 没重启且 1 小时内有效。
   超出就是重传,但至少孤儿行是**可见**的。）
  4. **解析期间要允许继续加图**。解析本就在后台跑,禁用上传入口纯属自找罪受。
     `UploadPage` 的队列是**可追加**的(`queueRef`),新图排队尾由同一个 worker 顺序处理——
     **别改成并发**:并发调模型只会互相拖慢还容易撞上游限流。
- **解析代理(可选)**:填了 `PARSE_PROXY_URL` 就把「调模型」外包给托管代理(`proxy/index.mjs`),
  用户本机**不需要自己的 Key**。代理**无状态、不落盘、不连 DB**;归一化/sanity/入库全留本机,
  所以**用户的报价表数据不经过服务端**。代理防刷是「轻」级(装机 ID 可刷新、内存计数重启清零),
  **真正的兜底是百炼/方舟控制台的账户消费上限**。
- **⚠️ 代理选托管平台:第一硬指标是「单请求上限 ≥600 秒」**,不是价格也不是易用性。
  代理是**同步**转发的,一个 HTTP 请求要挂 191s(报价表)~355s(海报),异步任务层在用户本机帮不到这段。
  **Render 免费层实测走不通**:12 次长请求存活 103~188 秒,没有一次活过 188s;心跳保活也救不了
  (1 字节和 4KB 各两轮,客户端收到 **0 字节**——路径把整个响应缓冲住了)。完整数据见 `deploy/proxy.md`。
  ⚠️ **换任何新平台,先用 `/debug/sleep?s=400` 压一次**(需 `PROXY_DEBUG=1`,默认关闭且有测试锁着)——
  **0 token 就能判死活**。别拿海报去撞:一次 2.2 万 token,撞完还不知道为什么。
- **要数字就去测,别估**。`llm.mjs` 每次调用打一行 `[llm] <model> in/out/total + 耗时`(只记数字不记正文)。
  实测:海报 22,558 token/355s、102 行报价表 18,538/191s、44 行 7,834/64s。
  ⚠️ 这轮凭直觉估海报「约 1 万 token」并据此给了限额建议,**实际是 2.2 倍**——
  海报走的豆包是推理模型,`out=19949` 里绝大部分是思维链(最终只吐 7 个档位),估算根本抓不到这层。
  限额撞上是**熔断不是提醒**(自动停服,且方舟 2 小时内改不回来),按估算设 = 拿故障赌运气。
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
- **⚠️ 一列打包了「区+排+座位」时,让模型【原样照抄】、后端拆——别让模型自己拆**。
  某些表的「虚拟位置」列写成 `라 区域 2 排 1X`,另有一列给座位掩码的取值范围 `(7-9)`。
  实测:要求模型自己拆,它会**丢掉区名**(拆成 section=`区域1`,韩文区名 라 整个没了);
  而让它整段照抄进 section,后端 `unpackSeatText`(`normalize.mjs`,纯函数有单测)一次就拆对。
  **这是「prompt 约束不可信」的又一例:模型负责 OCR,结构化交给确定性代码。**
  范围列仍要模型填进 `seat_no`,后端合并成 `1X(7-9)`。
  拆完仍带排号的会出**非阻塞** `packed_section` 警告——注意该检查必须看**归一化之后**的行,
  看模型原始输出只会满屏误报(踩过)。
- **新增任何模型解析入口,必须同时接 sanity 检查**(`server/lib/validate.mjs`)。
  已有两个:`/api/parse` → `checkUploadSanity`、`/api/parse-poster` → `checkPosterSanity`。
  漏接的后果不是"少个提示",而是**脏数据静默入库**——feat-014 第一版只做了报价入口,
  结果无关图片能一路走到海报确认页,且 `fillEventInfoFromPoster` 会把错误海报上的
  场馆/日期写进当前场次。**有 blocking 警告时不许写任何库**。
- **README 截图必须用演示数据,且用脚本重截**:`npm run demo && node scripts/screenshots.mjs && npm run demo:clean`。
  脚本自检当前场次是不是演示场(艺人名含 `STARLIT`),不是就退出。
  ⚠️ **改了 UI 就要重截**:上一版是手工截的、工具没留下,结果 UI 改了一整轮截图还停在旧版
  (首页大图里还是早就删掉的「首选/其次/再次」标签),而且没人补得动。
  依赖 `puppeteer-core` 故意用 `--no-save` 装,不进 `package.json`——维护者偶尔跑一次的工具,
  不该让每个 clone 的人都装一遍。
- **提交前必须扫一遍真实数据**:`ticket_data/`、`data/`、`experiments/**/samples|results`、
  `groundtruth.local.json` 都已 gitignore,但**代码/测试/文档里也可能夹带**。
  至少 grep 一遍:卖家名、真实价格、口令、以及**账号级标识符**——
  实测差点把火山方舟的真实接入点 ID(`ark/ep-2026…`)提交进公开仓库,它不是密钥但绑定账号,
  一律换成占位符。
- **删 event 必须走 `deleteEventCascade`**:`event_tiers`/`uploads`/`watchlist`/`listings`/
  `face_check_ignored` 都 `REFERENCES events(id)` 但**没有 ON DELETE CASCADE**,
  而 `foreign_keys=1` → 直接删父行会被外键拦住。**新增任何引用 events 的表,必须同时加进这里**。
  顺序必须是 `listings → watchlist → event_tiers → uploads → events`(叶子到根),整体包事务。
  **别在别处手写这套 DELETE**,用 `server/lib/deleteEvent.mjs`。删除前会自动 dump JSON 到 `data/deleted/`。
- **排序引擎的两层结构**(`server/lib/rank.mjs`):**志愿优先级永远是第一关键字**——
  用户明确说了想要哪个区,不能因为"别的区位置更好"就越级。志愿之内怎么排才由
  `mode` 决定(`value` 售价低 / `front` 离舞台近 / `stage` 备注贴台线索),
  `value` 是默认且**与历史行为一字不差**,改别的模式不许动它。
- **⚠️「反贴」的适用范围**(`server/lib/seatcues.mjs` 的 `rowRankOf`):反贴=该区朝向反了,
  **排号越大反而离舞台越近**。但**只有「贴舞台优先」模式才认它**(维护者定):
  前排优先 = 用户就是要**排号靠前**、按数字大小排、不猜朝向;贴舞台优先 = 要的是**离舞台近**,
  这时反贴才有意义。反贴标签**两种模式都照常显示**,让用户自己判断。
  实现上 `rowRankOf(l, { reversed })` 取负数,这样不需要知道该区总排数。
  但这只是**惯例不是铁律**,所以:①只反转排序、绝不改写 row 原文;②必须在榜单里显式打标签
  (`seat_labels`)让用户一眼能否决。排号读不出的沉底,**别当成第 0 排冲榜首**——
  宁可让用户看不到,也不能给假的"最优"。
  「前N排随机」按**最坏情况**(可能拿到第 N 排)参与排序:真实数据里「第一排随机/前三排随机/
  前五排随机」的 `row_rank` 全是 1,只看它前排优先分不出好坏,而且等于**替黄牛承诺了第一排**。
- **⚠️ 切换演唱会 = 页面组件必须重新挂载**:`UploadPage`/`RankPage`/`TrackPage`/`InfoPage` 在
  `App.jsx` 里**都**带 `key={currentEvent.id}`(`InfoPage` 漏过 → 里面内联的 `PosterPanel`
  会把 B 场的解析进度显示在 A 场页面上)。漏了 key 的话 React 复用同一实例 → 上一场的许愿池/预算/榜单
  残留到新场次,用户只能手动刷新(RankPage 就这么漏过)。新增按场次的页面时**一并给 key**。
- **报价表反推档位的三档口径**(`autoSeedFaces`,涉钱,别随手改):
  ① 有原价且 **≥2 条一致** → 连价一起建(标 `provisional=1` 待核对);
  ② 有原价但**只有孤证** → **完全不建**——"有价但不可信",建了等于把存疑的价写进基准;
     它在概览的校对块显示存疑,用户点「仍采纳」一键建,或点「✕ 删除」不再提示;
  ③ 报价表**压根没有原价列** → **建空档**(只建区、`face_price` 留空)。
     出发点:用户可能只传报价不传海报,把区先落进概览,他只需补价格,省得手敲区号。
     空档不做任何价格断言,不违反涉钱 human-in-loop —— 护栏保的是"可疑金额不得被当成原价",
     不是"不许建行"(`face-price-guard.test.mjs` 已按这个口径写清)。
- **聚合键**:跨表同位置聚合用 `positionKey`(`date|section|row`,**不含**卖家/价格/时间);
  `fingerprint` **含**卖家(用于同卖家跨批次追踪)。见 `server/lib/normalize.mjs` / `fingerprint.mjs`。
- **海报判色:模型选型已用真图量化过(feat-022),别凭感觉换**。三张真海报 + 人工 ground truth,
  口径=「区→原价」精确匹配的召回/精确率:

  | 模型 | pondphuwin(86档) | gmm(48档) | txt(115区) | 耗时 |
  |---|---|---|---|---|
  | 豆包 `ark/ep-*` | **80.2% / 98.6%** | **93.8% / 97.8%** | **93.9% / 100%** | 399~554s |
  | `qwen3-vl-flash-2026-01-22` | 31.4% / 64.3% | — | — | 40s |
  | `qwen-vl-max` | 30.2% / 60.5% | — | — | 85s |
  | `kimi-k2.6` | 31.4% / 84.4% | — | — | 529s |
  | `qwen3-vl-plus` | 11.6% / 23.3% | 79.2% / 79.2% | 403 免费额度耗尽 | 83s |

  **豆包三张全胜且几乎不幻觉**,代价是慢 5~7 倍(海报是建场时一次性操作,已异步化,可接受)。
  剩余误差的正道仍是**人工校对**:确认页多选批量改价 + 概览页「✎ 校对档位」(feat-024)。
  ⚠️ **像素比色(让模型出 bbox + 后端解码图片按 RGB 最近邻匹配图例)已实测失败并回退**——
  根因是 **Qwen-VL 的 bbox 空间定位不准**(偏移约一个格),不是颜色数学。
  **没有更可靠的区块定位方案前,不要重试像素比色。**
- **长表不要急着上「切图分批解析」**。同一张 102 行表:整图 **102/102 / 184s**;
  切 4 片并发 **99/102 / 51s**(快 3.6× 但**静默漏 3 行**)。涉钱产品漏报价是硬伤,
  且解析已异步化、用户不干等,所以**默认走整图**。切图只作**超长表兜底**(整图仍 `partial` 时),
  且必须配「网格线计数对账」才允许上。实测经验(脚本在 `experiments/vision-model-benchmark/`):
  「固定像素+重叠+内容对齐」**不可行**(模型会漏读相邻近似重复行导致对不齐,且表里存在
  **合法重复行**不能按内容去重);正解是**沿探测到的表格网格线切**,切口落在行间 → 零重叠直接拼。

## 验证命令(claim done 前必跑)

```bash
npm test          # vitest:后端纯函数(node 环境) + 前端组件(jsdom)—— 必须全绿,不打网络
npm run build     # vite 生产构建必须通过(前端改动后)
npm run dev       # 可选:起后端 8788 + 前端 5174,人工走查完整流(改交互/UI 时)
```

> ⚠️⚠️ **改了 `server/` 下的任何文件,必须重启后端**——`npm run dev` 里 **vite 前端热更新,
> 但 Node 后端不会**。让用户对着旧后端测,会得到**看起来像 bug 的假象**,极难自证。
> **已经栽过两次**,都浪费了整轮排查:
>   1. 新增的 `POST /api/parse-jobs/:id/claim` 路由在旧进程上 404 → 前端把每张表都判成
>      "已入库"→ 全变成 0 报价的孤儿,被当成"上传功能坏了"。
>   2. `tierLabel`(第N志愿)和排序 `mode` 都在后端算 → 前端刷新一百次也不会变,
>      被当成"改动没生效"。
> **交付给用户测试之前先重启后端,并在回复里说明你重启过了。**
> 重启:`kill` 掉 8788 上的进程再 `npm run dev`(见 progress.md 里的写法)。

- 组件测试在 `src/test/`,文件头写 `/** @vitest-environment jsdom */` 切环境;
  后端纯函数在 `server/test/`,跑 node 环境。`vitest.config.js` **必须挂 `react()` 插件**,
  否则 `.jsx` 不被转换,报 `React is not defined`。
- **写完回归测试要反向验证**:把修复临时撤掉,确认测试真的变红,再恢复。
  通过的测试 ≠ 有效的测试。
  ⚠️ **打断后没变红,先怀疑测试本身没生效**,而不是"这条不用测"。这轮抓到两次假绿:
  ① 测 claim 失败放行时,mock 没回调 `onJob` → `claimOk` 因"没有任务号"直接放行,根本没走到那条路径;
  ② 测「贴舞台优先认反贴」时,造的数据两种算法结果相同(反贴那条排号更小)→ 认不认都一样。
  **造数据时要问自己:如果被测逻辑反过来,这组数据的结果会不同吗?**

- `npm test` 不需要 `BAILIAN_API_KEY`;只有真解析截图/海报才需要 `.env` 里的 key。
- 端到端验证解析质量需真调 Qwen-VL(约 60–120s/次),仅在动 `parse.mjs` prompt 时做。

## 关键文件地图

```
server/
  index.mjs         # Express + 全部 API(events / parse / parse-poster / parse-jobs / rank / watch-track …)
  parse.mjs         # 视觉模型解析截图/文本/海报 + 所有 prompt(强制溯源);配了代理则转发给代理
  llm.mjs           # 厂商无关转发(bailian/ark/kimi/glm,key 服务端) + 长请求超时处理
  db.mjs            # node:sqlite 建表 + guarded ALTER
  lib/
    rank.mjs        # 核心排序:分层偏好 + 预算 → 性价比最优(纯函数,有单测)
    normalize.mjs   # 座位/日期/价格归一化 + positionKey(纯函数,有单测)
    fingerprint.mjs # 跨批次同位置追踪键,含卖家(纯函数,有单测)
    jobs.mjs        # 后台解析任务登记簿(内存,纯函数式,有单测)
    quota.mjs       # 解析代理的每装机/全局每日配额(纯函数,有单测)
    parseProxy.mjs  # 代理的**客户端**侧:配了 PARSE_PROXY_URL 就把调模型外包出去
  test/             # vitest 单测
proxy/
  index.mjs         # 托管的解析代理(无状态/不落盘/不连 DB)。部署见 deploy/proxy.md
                    # 含 /debug/sleep 平台诊断端点(PROXY_DEBUG=1 才开,默认关闭有测试锁)
scripts/
  seed-demo.mjs     # 造虚构演示场(截图素材 + 无 Key 体验)
  screenshots.mjs   # 重截 README 的 5 张截图(puppeteer-core,只认演示场)
src/
  App.jsx  api.js
  lib/               # usePointerDrag(拖拽) pollParseJob+useParseJob(轮询) parseProgress(进度)
  components/        # EventModal(建场+海报确认) UploadPage UploadEditor(纠错) InfoPage(概览/校对档位)
                    # RankPage(找位置) TrackPage(追踪) TrendsPage(占位) ParseProgress(解析进度条)
                    # SourceViewer(溯源弹窗) SourceThumb(行缩略图)
experiments/
  vision-model-benchmark/   # 离线模型对比 + 长表切图实验(不调产品 API、不写 SQLite)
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
