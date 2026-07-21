#!/usr/bin/env bash
# 一键上线：构建前端 → 单端口起服务 → 开 Cloudflare 隧道拿公网 https 地址。
# 用法：./deploy/tunnel.sh        （Ctrl-C 同时停掉服务和隧道）
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-8788}"

# ── 1. 前置检查 ────────────────────────────────────────
if ! command -v cloudflared >/dev/null 2>&1; then
  cat <<'EOF'
✗ 没装 cloudflared。装一下（免 sudo，独立二进制）：

  mkdir -p ~/.local/bin
  curl -sL -o ~/.local/bin/cloudflared \
    https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
  chmod +x ~/.local/bin/cloudflared

确保 ~/.local/bin 在 PATH 里，然后再跑本脚本。
EOF
  exit 1
fi

if ! grep -qE '^APP_PASSCODE=.+' .env 2>/dev/null; then
  cat <<'EOF'
✗ .env 里 APP_PASSCODE 是空的。

隧道地址虽然是随机长串，但它是**公网可达**的——不设口令等于把你的全部
报价数据和上传原图对外敞开。请先在 .env 里设一个：

  APP_PASSCODE=你的口令

EOF
  exit 1
fi

# ── 2. 构建 + 起服务 ───────────────────────────────────
echo "▶ 构建前端…"
npm run build

echo "▶ 启动服务（单端口 $PORT）…"
npm start & SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT INT TERM
sleep 3

if ! curl -sf "http://localhost:$PORT/api/config" >/dev/null; then
  echo "✗ 服务没起来，看上面的报错"; exit 1
fi
echo "✓ 本地服务就绪"

# ── 3. 开隧道 ─────────────────────────────────────────
echo "▶ 开 Cloudflare 隧道，下面会打印一个 https://xxx.trycloudflare.com 地址："
echo "  （手机浏览器打开它 → 输入口令 → 就能用了）"
echo
# ⚠️ --protocol http2 --edge-ip-version 4 不能去掉：
# 默认走 QUIC over IPv6，而 WSL2 这边 IPv6 不通，日志会刷
#   "failed to accept QUIC stream: ... sendmsg: network is unreachable"。
# 现象是小请求（登录/列表/文本解析）正常，**一上传图片就 502**——
# 因为几百 KB 的 multipart body 撑爆了那条半死的 QUIC 流。实测换成 http2+IPv4 后图片上传恢复正常。
cloudflared tunnel --url "http://localhost:$PORT" --protocol http2 --edge-ip-version 4
