import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// 核心是后端纯函数（排序/归一化/指纹），用 node 环境跑，快且无 DOM 依赖。
// 前端组件测试（删除流程、许愿池拖拽）在文件头写 /** @vitest-environment jsdom */ 单独切环境；
// react 插件必须挂上，否则 .jsx 不会被转换（会报 React is not defined）。
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    include: ['server/**/*.test.mjs', 'src/**/*.test.{js,jsx}'],
    globals: true,
  },
})
