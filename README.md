# Atoms Demo — 中文对话式 React 应用生成工作台

基于 Next.js App Router、Vercel AI SDK、Sandpack 与 Supabase 构建的第一版中文 React 应用生成工作台，支持完整闭环：

**访客进入 → 创建项目 → 描述需求 → 单 Agent 流式工具循环生成代码 → Sandpack 浏览器实时预览与交互 → 多轮追加修改 → 刷新/重开恢复 → 版本历史查看与回退 → 编译错误检测与一键修复。**

- **在线体验链接（Vercel）**：`https://atoms-demo-eta-virid.vercel.app`（独立预览部署：`https://atoms-demo-4fim7iqa3-cider5.vercel.app`）
- **功能演示文档与截图**：[docs/DEMO.md](./docs/DEMO.md)
- **开发计划基准**：[DEVELOPMENT_PLAN.md](./DEVELOPMENT_PLAN.md)

> **在线模型状态说明**：当前 Vercel 部署已连通 Supabase Anonymous Auth + Postgres + RLS 与 Sandpack 浏览器沙箱，但项目环境中尚未配置 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_ID`。按开发计划 §5.2 约定，生产运行不提供静默模拟兜底；在 Vercel 环境变量补充支持流式工具调用的模型服务配置后，在线体验即可直接发起真实模型生成。

---

## 1. 系统架构与复用组件

```text
Next.js App Router 深色工作台（桌面三栏 / 窄屏标签切换）
├── ProjectSidebar      左侧折叠项目栏、新建项目、今日额度（20次/日）与访客会话提示
├── ChatPanel           @ai-sdk/react useChat 流式对话、3 个仅填入输入框的示例提示词、真实工具卡片与失败重试
└── SandpackWorkspace   右侧「预览 / 代码（只读）/ 版本」三标签；独立显示保存状态与预览状态
        │
        ▼
Next.js 服务端 API（Node.js Runtime，聊天路由 maxDuration = 180s）
├── GET/POST /api/projects                  项目列表与创建（自动生成初始模板 v1）
├── GET      /api/projects/:id              恢复当前代码、对话（含工具记录）、版本摘要与超时任务回收
├── POST     /api/projects/:id/chat         单 Agent 工具循环（最多 8 步、内部 120s 时限）
│   ├── 内置网页开发规范                     src/lib/agent/web-dev-guide.md
│   ├── read_project                        读取当前虚拟文件与规范约束
│   ├── write_files                         路径/扩展名/12文件/128KB/外部包/URL导入/TypeScript AST 校验
│   └── save_version                        事务提交不可变版本快照（单 run 最多一次）
├── GET      /api/projects/:id/versions/:v  查看任意历史版本快照
└── POST     /api/projects/:id/restore      基于历史快照生成新版本，保留完整历史
        │
        ▼
Supabase Anonymous Auth + Postgres + RLS + 事务 RPC
├── projects / versions / runs / messages / daily_generation_usage
├── 四张核心表与额度表全部启用 RLS，撤销客户端直接写权限
└── 全部写入经 SECURITY DEFINER 事务函数（锁项目行、幂等、单任务、版本冲突、原子日限额）
```

### 复用组件清单

- **平台界面**：`next`、`react`、`tailwindcss`、`@radix-ui/react-tabs`、`@radix-ui/react-slot`、`class-variance-authority`、`lucide-react`（shadcn/ui 风格深色组件位于 `src/components/ui/`）。
- **Agent 与流式协议**：`ai`（v6 `streamText`、`tool`、`stepCountIs`、`prepareStep`、`createUIMessageStream`）、`@ai-sdk/react`（`useChat`）、`@ai-sdk/openai-compatible`、`zod`。
- **预览与校验**：`@codesandbox/sandpack-react`（浏览器端独立 iframe 沙箱，不向预览传递任何密钥或凭据）、`typescript` Compiler API（服务端语法与导入检查）。
- **身份与持久化**：`@supabase/supabase-js`、`@supabase/ssr`（Supabase Anonymous Auth + Postgres + RLS）。

---

## 2. 环境变量配置

复制 `.env.example` 为 `.env.local` 并填写本地值（已有 `.env.local` 时直接编辑，切勿覆盖或提交真实密钥）：

| 变量名 | 用途 |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | Supabase Management API 令牌，供 `npm run db:migrate` 执行迁移使用，非公开 key |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目 URL（如 `https://<ref>.supabase.co`） |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase 公开 Publishable / Anon Key（配合 RLS 使用） |
| `MODEL_BASE_URL` | OpenAI 兼容模型服务基础地址（需支持流式工具调用） |
| `MODEL_API_KEY` | 服务端模型访问密钥（仅服务端读取，绝不下发至浏览器或 Sandpack） |
| `MODEL_ID` | 模型 ID |
| `VERCEL_SIGNING_KEY` | 按外部约定保留，不作为 Vercel 部署 API token |

> **安全说明**：`.env.local` 已被 `.gitignore` 忽略；服务端日志只记录脱敏元信息，不输出任何密钥或完整用户代码。

---

## 3. 可复现的安装、迁移、启动、构建与测试步骤

### 3.1 基于锁文件安装依赖

```bash
npm ci
```

### 3.2 应用数据库迁移（需在 Supabase 开启 Anonymous Auth）

仓库迁移文件位于 [supabase/migrations/0001_atoms_demo.sql](./supabase/migrations/0001_atoms_demo.sql)。配置好 `SUPABASE_ACCESS_TOKEN` 与 `NEXT_PUBLIC_SUPABASE_URL` 后执行：

```bash
npm run db:migrate
```

也可直接将 `supabase/migrations/0001_atoms_demo.sql` 粘贴至 Supabase SQL Editor 或使用 `supabase db push` 执行，并确保在 Supabase Authentication → Providers 中启用 **Anonymous Sign-Ins**。

### 3.3 本地开发与生产构建

```bash
# 类型检查
npm run typecheck

# 本地开发启动（http://localhost:3000）
npm run dev

# 生产构建与启动
npm run build
npm run start
```

### 3.4 定向测试（工具校验、Agent 循环夹具、真实 Supabase 事务与 RLS 隔离）

```bash
# 运行全部 Vitest 定向测试（单元 + 真实 Supabase 集成测试）
npm test

# 或分开执行：
npm run test:unit   # 工具输入校验（路径/大小/导入/AST）+ Agent 工具循环夹具（步骤上限/自修复/失败保留）
npm run test:db     # 真实 Supabase Anonymous Auth、事务保存与恢复、并发、幂等、版本冲突、20次限额与双访客 RLS 隔离
```

### 3.5 浏览器端到端验收测试（覆盖 8 项验收标准）

端到端测试会自动拉起本地 OpenAI 兼容 SSE 模型夹具服务（`tests/helpers/fixture-model-server.mjs`）与已构建的 Next.js 服务（端口 `3100`），通过真实 Chrome 浏览器、真实 Supabase 后端与真实 Sandpack 沙箱逐项验证全部 8 项验收标准：

```bash
npm run build
npm run test:e2e
```

若本机未安装 Chrome，可通过 `npx playwright install chromium` 安装后以 `PLAYWRIGHT_USE_BUNDLED_CHROMIUM=1 npm run test:e2e` 运行。如需重新采集演示截图到 `docs/demo/`，执行：

```bash
CAPTURE_DEMO=1 npm run test:e2e
```

---

## 4. 验收标准核对说明

1. **现场读书清单生成与交互**：支持添加书目、切换「想读/在读/已读」状态与按状态筛选，并展示真实 `read_project` / `write_files` / `save_version` 工具卡片。
2. **连续追加修改**：依次追加「增加作者字段」「改成深色主题」，原有添加、状态切换、筛选功能保持可操作。
3. **刷新与关闭重开恢复**：同一浏览器刷新及关闭重开后，恢复访客身份、项目列表、对话记录与最新代码预览。
4. **多项目隔离**：新建第二个项目并切回第一个，项目内容、对话与版本完全独立。
5. **版本查看与回退**：支持预览历史快照与「恢复此版本」，恢复生成新不可变版本（`vN+1`）并保留完整历史，可在恢复出的版本上继续修改。
6. **编译/运行错误修复**：Sandpack 报错时顶部独立显示「预览编译失败」与错误详情，点击「修复错误」将错误与当前代码提交给同一 Agent 修复并生成新版本。
7. **异常保留与幂等并发**：模型鉴权/限流/网络/超时失败、保存失败及重复 `requestId` 提交均保留先前已提交版本；同一 `requestId` 最多产生一次版本提交，同项目同时仅允许一个运行中任务。
8. **双访客访问隔离**：两个独立访客会话受 Supabase RLS 与 RPC 归属校验隔离，无法读取或修改对方项目，且客户端无权直接写 `projects`/`versions`/`runs`/`messages`。

---

## 5. 已知限制与后续扩展方向

### 第一版边界与已知限制

- **生成应用范围**：仅限浏览器端 React + TypeScript + 普通 CSS 单页应用（最多 12 个可编辑文件、总大小不超过 128 KB），禁止安装第三方 npm 包、URL 外部导入或服务端代码执行。
- **访客身份限制**：访客身份绑定当前浏览器存储，清除浏览器数据或更换设备后无法找回原项目（工作台侧边栏已明确提示）。
- **生成应用内业务数据**：默认使用 React 组件状态保存，不自动为生成应用分配云端业务数据库或跨设备数据同步。
- **Sandpack 外部依赖**：浏览器预览依赖外部 Sandpack 打包服务；若网络不可达，界面会明确显示「预览资源不可达」与重载入口，不会误报为就绪。
- **暂未实现项**：多智能体协作、MCP 管理、动态 Skill 加载、手动代码编辑、代码打包导出及生成应用独立发布。

### 后续扩展方向

1. **账号升级绑定**：支持访客一键绑定邮箱或 OAuth 账号，将匿名项目平滑迁移至持久化账号。
2. **代码编辑与导出**：在只读代码面板基础上增加受控手动编辑（走同一校验与版本快照链路）及 ZIP/GitHub 导出。
3. **自托管 Sandpack Bundler**：消除对公共打包服务的网络依赖，提升国内访问稳定性与加载速度。
4. **更细粒度的版本对比**：在版本面板提供相邻版本的行级 Diff 视图。
