# 前端 · 本地键值工作台

基于 Vite + React 19 + TypeScript 的单页应用，提供「时间旅行 KV 存储」的图形界面：写入/读取/删除键、查看单键变更历史、回滚整个库到指定版本。数据全部经同源 JSON 接口与本地后端交互，不访问外部网络。

## 目录

```
frontend/
├── index.html          # HTML 入口
├── public/             # 静态插图（empty.svg、layers.svg）
├── src/
│   ├── main.tsx        # React 挂载入口
│   ├── App.tsx         # 顶层状态与请求编排
│   ├── api.ts          # 所有后端请求收口于此（含类型与 ApiError）
│   ├── Workspace.tsx   # 键列表、时间线等视图
│   ├── StoreDialog.tsx # 写入/读取/历史/回滚对话框
│   ├── Icon.tsx        # 图标组件
│   ├── style.css       # 样式
│   └── App.test.tsx    # Vitest 测试，用例名标注 REQ-0006-0N
├── package.json
├── package-lock.json
├── tsconfig.json       # strict + noUnusedLocals/Parameters
└── vite.config.ts      # /api、/health 代理到 http://127.0.0.1:8000，Vitest 配置
```

## 运行

依赖已装在 `node_modules/`，Node.js 22+。在项目根目录执行 `npm run dev:backend` 启动后端，再执行 `npm run dev:frontend` 启动本前端，打开 Vite 输出的地址（默认 `http://localhost:5173/`）。也可在本目录直接跑 `npm run dev`。

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Vite 开发服务器，接口请求代理到后端 |
| `npm run build` | `tsc --noEmit` 后打包到 `dist/` |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | Vitest 单元测试（`src/**/*.test.ts(x)`） |

离线安装：`npm ci --offline`（需要完整的 npm 缓存）。

## 约束

- 分层红线（见 `docs/10-architecture/红线与约束.md` 第 11、13 条）：所有 `fetch` 调用收口到 `src/api.ts`，组件不直接拼请求；前后端不互相依赖；测试名标注对应 REQ ID。
- 接口契约以 `contracts/api.md` 为准，错误按 `ApiError.code` 判断，不自动重试非幂等写入；回滚需显示将永久移除的变更范围并二次确认。
