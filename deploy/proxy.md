# 解析代理部署（feat-023 方案B · 托管侧）

## 它是什么

一个**无状态**的小服务，唯一职责：持有百炼 API Key，代用户调视觉模型，把 JSON 原样还回去。
目的是让用户**不必自备 Key**——那是当初判断的真正上手门槛。

它**不做**的事（改代码前请守住）：

- 不连数据库、不写文件、不记日志正文
- 不做归一化 / sanity 检查 / 入库 / 补全场次信息——这些全在用户本机
- 因此**用户的报价表数据不经过这里**；经过的只有那张图和模型返回的 JSON，用完即弃

## 本地起

```bash
npm run proxy          # 默认 :8790
curl localhost:8790/health
```

用户端（另一台机器/另一份 .env）只要填上代理地址就会自动改走代理：

```bash
PARSE_PROXY_URL=https://你的代理域名
```

留空则维持直连百炼（维护者本机就该留空）。

## 部署到 Render 免费层（推荐）

代理**无状态、不需要持久磁盘**，所以 Render 免费层那个致命短板（无盘、重启丢数据）对它不适用。

1. 把仓库推到 GitHub
2. Render → New → Web Service → 连 GitHub 仓库（之后每次 push 自动重新部署）
3. 配置：
   - Build Command: `npm ci`
   - Start Command: `npm run proxy`
   - Instance Type: Free
4. Environment 里加：

   | Key | Value |
   |---|---|
   | `BAILIAN_API_KEY` | 你的百炼 Key |
   | `PARSE_MODEL` | `bailian/qwen-vl-max` |
   | `POSTER_MODEL` | `bailian/qwen3-vl-plus` |
   | `LLM_TIMEOUT_MS` | `600000` |
   | `PROXY_PER_INSTALL_DAILY` | `30` |
   | `PROXY_GLOBAL_DAILY` | `1500` |
   | `PROXY_PORT` | `10000`（Render 的默认端口） |

   ⚠️ `PROXY_PORT` **必须显式设**。代理**故意不回退到 `PORT`**——本地 `.env` 里的 `PORT`
   是主服务(8788)的，回退会让 `npm run proxy` 悄悄抢占主服务端口（实测踩过）。

### 免费层的两个已知代价

- **闲置 15 分钟休眠**，下次请求冷启动约 1 分钟。用户端可以先打 `/health` 唤醒再发解析请求
  （解析本身就要 1~2 分钟，用户对等待有预期）。
- **进程重启计数清零**：配额是内存计数，休眠/重启后归零，所以全局上限实际是
  「每次唤醒后的上限」，偏松。

## 防刷的真实强度（别高估）

按「轻」级别做的，明确边界：

- 装机 ID 是客户端生成的匿名 UUID，**刷新它零成本** → 挡得住误用和顺手薅，挡不住蓄意刷量
- 内存计数，重启即清零（见上）

**真正的硬兜底是百炼控制台的账户消费上限**——部署前务必去设一个你能承受的月度上限。
这一条比代码里的任何配额都可靠。

## 验证清单

```bash
npm test                                   # quota / proxy / parseProxy 全绿
curl https://你的代理域名/health            # {"ok":true,"hasKey":true,...}
# 用户端填上 PARSE_PROXY_URL 后，传一张报价截图走完整流程
```

确认 `/health` 返回里**没有** Key 本身（只有 `hasKey: true/false`）。
