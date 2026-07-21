import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// 开发期把 /api 反代到本地 server（默认 8788），前端与后端同源、免 CORS，
// 且 API Key 永远不进浏览器。
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const proxyPort = env.PORT || '8788'
  return {
    plugins: [react()],
    // 自动 JSX 运行时：组件测试里不必每个文件 import React
    esbuild: { jsx: 'automatic' },
    server: {
      port: 5174,
      host: true,
      proxy: {
        '/api': { target: `http://localhost:${proxyPort}`, changeOrigin: true },
      },
    },
    // 单测：后端纯函数跑 node（快），组件测试用文件头的
    // /** @vitest-environment jsdom */ 单独切到 jsdom。
    test: { environment: 'node' },
  }
})
