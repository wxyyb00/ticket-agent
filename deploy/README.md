# 上线：把本机服务变成手机能开的网址

单用户模式：**这台笔记本就是服务器**，Cloudflare 隧道把它暴露成一个公网 https 地址，
口令网关挡住路人。数据（`data/ticket.db` + `data/uploads/`）仍然全在本机，不上云。

## 已知限制（重要）

> **笔记本关机 / 睡眠 / WSL 停了 → 网址立刻打不开。**
> 这是选这个方案换来的代价（免费、零迁移、今天就能用）。
> 真要 7×24 在线，得走 feat-010：迁 Postgres + 对象存储 + 云服务器。

WSL 额外注意：Windows 休眠会把 WSL 一起挂起。想让它稳一点，在 Windows 侧
电源设置里把「睡眠」设成「从不」（插电时）。

## 一次性准备

1. **设口令**（必须）——编辑 `.env`：
   ```
   APP_PASSCODE=你自己的口令
   ```
   留空 = 网关不启用，**隧道地址等于公开你的全部数据**。脚本会拦着不让你这样上线。

2. **装 cloudflared** —— 本机**已装好**（`~/.local/bin/cloudflared`，免 sudo 的独立二进制）。
   将来换机器时重装：
   ```bash
   mkdir -p ~/.local/bin
   curl -sL -o ~/.local/bin/cloudflared \
     https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
   chmod +x ~/.local/bin/cloudflared
   ```
   （确保 `~/.local/bin` 在 `PATH` 里；本机已经在。）

## ⚠️ 上传图片突然 502 / 前端报 Failed to fetch → **重启 cloudflared**

**症状很有迷惑性**：登录、列表、粘贴文本解析全都正常（小请求挤得过去），
但**一上传图片就 502**，前端显示 `Failed to fetch`，而且服务器上**连 upload 行都没有**
（`/api/parse` 是在调模型之前就落库的，没有行 = 请求根本没到）。

**已确认的原因**：cloudflared 跑久了（实测那次已连续运行 5 小时+），
它的 QUIC 连接会劣化成半死状态，日志里反复刷：

```
failed to accept QUIC stream: write udp [::]:xxxxx->[2606:4700:a0::4]:7844:
sendmsg: network is unreachable
```

小请求还能从这条连接挤过去，几百 KB 的 multipart 图片就崩 → 502。

**修法就是重启 cloudflared**（`deploy/tunnel.sh` 重跑一遍即可）。

> 诚实记录：一开始以为是「QUIC over IPv6 在 WSL2 不通」，加了
> `--protocol http2 --edge-ip-version 4` 后确实恢复了，就以为是参数的功劳。
> 但后来一个**没带这两个参数、照样走 QUIC** 的新进程，图片上传同样 200 正常。
> **所以起作用的是"重启"，不是参数。** 参数留着当保险（QUIC 报错在日志里是真的），
> 但排障时第一步应该是重启，别在参数上绕。

**判断是不是这个问题**：同一张图走 `http://localhost:8788` 能成、走隧道 502 → 就是它。

## 路径 1：快速上线（不用 Cloudflare 账号）

```bash
./deploy/tunnel.sh
```

会依次构建前端、起单端口服务、开隧道，最后打印一个
`https://<随机词>.trycloudflare.com`。手机浏览器打开 → 输口令 → 用。

**特点**：零配置。**代价**：每次重启地址都变，且 Cloudflare 不保证可用性。
适合先试试手感。

## 路径 2：固定域名（免费 Cloudflare 账号 + 你自己的域名）

地址不再变，可以存成手机书签/加到主屏。

```bash
cloudflared tunnel login                      # 浏览器点一次授权
cloudflared tunnel create ticket-agent        # 记下生成的 tunnel UUID
cloudflared tunnel route dns ticket-agent ticket.你的域名.com

# 前端构建 + 起服务
npm run build && npm start &

# 起隧道（指向本地 8788）
cloudflared tunnel run --url http://localhost:8788 ticket-agent
```

开机自启（可选，systemd）：
```bash
sudo cloudflared service install
```

## 手动分步（不想用脚本时）

```bash
npm run build     # 产出 dist/
npm start         # 单端口 8788，同时供 API 和前端页面
# 另开一个终端
cloudflared tunnel --url http://localhost:8788
```

`npm start` 和 `npm run dev` 的区别：`dev` 是前端 5174 + 后端 8788 两个端口（带热更新），
`start` 是后端一个端口把 `dist/` 也一起供出去——隧道只能暴露一个端口，所以上线走 `start`。

## 安全边界

口令网关是**防路人**，不是防定向攻击：单口令 + HttpOnly cookie + 登录失败限速
（同 IP 每分钟 5 次，超了 429）。对一个只有自己用的比价工具足够。
真要给别人用（多账号、数据隔离），见 `feature_list.json` 的 feat-009。

百炼 API Key 始终只在服务端 `.env`，任何情况下不下发浏览器。
