#!/bin/bash
# ticket-agent 标准启动 / 验证入口。写码前跑一次确认环境健康。
# 不启动服务器(那是 `npm run dev` 的事);只做:Node 版本断言 + 依赖 + npm test。
set -e

echo "=== ticket-agent Harness 初始化 ==="

# 1) Node 版本:node:sqlite(DatabaseSync)需要 Node 24+
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)
echo "Node 版本: $(node -v 2>/dev/null || echo '未安装')"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "❌ 需要 Node >= 24(项目用内置 node:sqlite,禁止 better-sqlite3)。请升级后重试。"
  exit 1
fi
echo "✓ Node 版本满足"

# 2) 依赖:仅在缺失时安装
if [ ! -d node_modules ]; then
  echo "=== 安装依赖(npm install)==="
  npm install
else
  echo "✓ node_modules 已存在(跳过安装)"
fi

# 3) 验证:纯函数单测(不打网络,不需要 API Key)
echo "=== 运行单测(npm test)==="
npm test

echo ""
echo "=== 验证完成 ✓ ==="
echo ""
echo "提示:"
echo "- 解析截图/海报需 .env 里的 BAILIAN_API_KEY;单测不依赖它。"
echo "- 人工走查完整流:npm run dev(后端 8788 + 前端 5174)。前端改动后另跑 npm run build。"
echo ""
echo "下一步:"
echo "1. 读 feature_list.json,看当前特性状态"
echo "2. 挑【一个】未完成特性来做"
echo "3. 只实现该特性,不碰无关文件"
echo "4. claim done 前重跑验证(npm test / 必要时 npm run build)"
