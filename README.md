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
| `SUPABASE_ACCESS_TOKEN` | Supabase Management API 令牌，供 `npm run db:migrate` 与 `npm run auth:configure` 使用，非公开 key |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目 URL（如 `https://<ref>.supabase.co`） |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase 公开 Publishable / Anon Key（配合 RLS 使用） |
| `SUPABASE_SECRET_KEY` | 仅服务端使用的 Supabase Secret / Service Role 密钥（用于 `/admin` 与账号状态校验，绝不暴露至浏览器） |
| `NEXT_PUBLIC_APP_URL` | 站点规范访问地址（如 `https://atoms-demo-eta-virid.vercel.app`），用于认证回调白名单 |
| `MODEL_BASE_URL` | OpenAI 兼容模型服务基础地址（需支持流式工具调用） |
| `MODEL_API_KEY` | 服务端模型访问密钥（仅服务端读取，绝不下发至浏览器或 Sandpack） |
| `MODEL_ID` | 模型 ID |
| `RESEND_API_KEY` | Resend 服务端发件密钥（仅用于配置 Supabase Custom SMTP，正式配置前务必轮换任何曾暴露的密钥） |
| `RESEND_FROM_EMAIL` | 已在 Resend 完成域名验证的发件地址（如 `noreply@yourdomain.com`） |
| `RESEND_FROM_NAME` | 发件人显示名（默认 `Atoms Demo`） |
| `ADMIN_BOOTSTRAP_EMAIL` | 受控初始化首位管理员的目标已验证邮箱（默认留空，不自动赋权任意用户） |
| `VERCEL_SIGNING_KEY` | 按外部约定保留，不作为 Vercel 部署 API token |

> **安全说明**：`.env.local` 已被 `.gitignore` 忽略；服务端日志只记录脱敏元信息，不输出任何密钥或完整用户代码。

---

## 3. 可复现的安装、迁移、启动、构建与测试步骤

### 3.1 基于锁文件安装依赖

```bash
npm ci
```

### 3.2 应用数据库迁移（需在 Supabase 开启 Anonymous Auth、Email Auth 与 Manual Linking）

仓库迁移文件位于：
- [supabase/migrations/0001_atoms_demo.sql](./supabase/migrations/0001_atoms_demo.sql)（第一阶段核心表与事务 RPC）
- [supabase/migrations/0002_auth_accounts_and_admin.sql](./supabase/migrations/0002_auth_accounts_and_admin.sql)（第二阶段 `user_profiles`、`admin_audit_logs`、自动同步触发器与停用账号 SELECT RLS 校验）
- [supabase/migrations/0003_phase2_hardening.sql](./supabase/migrations/0003_phase2_hardening.sql)（第二阶段加固：故障安全 `is_active_account`、全部 6 个 `SECURITY DEFINER` 写入 RPC 统一校验启用状态、精确邮箱冲突校验函数、原子化的管理员停用/恢复与初始化提权审计 RPC）
- [supabase/migrations/0004_round2_consistency.sql](./supabase/migrations/0004_round2_consistency.sql)（第二阶段跨实例一致性：管理员状态变更分布式租约与权威对齐 RPC、服务端不透明一次性且绑定 `session_id` 的密码恢复会话表与原子消费 RPC）

配置好 `SUPABASE_ACCESS_TOKEN` 与 `NEXT_PUBLIC_SUPABASE_URL` 后执行：

```bash
npm run db:migrate
```

也可直接将上述三个迁移 SQL 按序粘贴至 Supabase SQL Editor 执行，并确保在 Supabase Authentication → Providers/Settings 中启用 **Email**（关闭自动确认 `mailer_autoconfirm=false`）、**Anonymous Sign-Ins** 与 **Manual Linking**（`security_manual_linking_enabled=true`，访客原地绑定邮箱所必需）。

### 3.2.1 认证邮件（Resend Custom SMTP）与允许回调地址配置

在 `.env.local` 中配置全新的（轮换后的）`RESEND_API_KEY`、已完成域名验证的 `RESEND_FROM_EMAIL`、`RESEND_FROM_NAME` 与 `NEXT_PUBLIC_APP_URL`（如需临时允许特定预览域名可额外设置 `ALLOWED_AUTH_ORIGINS`）后，运行：

```bash
npm run auth:configure
```

该脚本会先读取现有 Supabase Auth 配置以保留既有设置，再通过 Supabase Management API 配置：
- **Custom SMTP（Resend）**：当提供 `RESEND_API_KEY` 与 `RESEND_FROM_EMAIL` 时，配置 Host `smtp.resend.com`、Port `465`、Username `resend`、Password `RESEND_API_KEY`、Sender `RESEND_FROM_EMAIL`；未提供时保留现有 SMTP 配置不覆盖。
- **访客原地升级支持**：开启 `security_manual_linking_enabled = true`、`external_email_enabled = true`、`external_anonymous_users_enabled = true`、`mailer_autoconfirm = false`，并关闭 `mailer_secure_email_change_enabled = false`（避免 Supabase Auth 在匿名用户无旧邮箱时触发 `Email address "" is invalid` 的双确认已知问题）。
- **严格的非通配回调地址白名单（`uri_allow_list`）**：仅为明确可信来源（`https://atoms-demo-eta-virid.vercel.app`、`NEXT_PUBLIC_APP_URL`、可选 `ALLOWED_AUTH_ORIGINS` 以及本地开发/测试固定端口 `http://localhost:3000`、`http://127.0.0.1:3000`、`http://127.0.0.1:3100`）配置精确回调路径 `/auth/callback` 与 `/auth/reset-password`（不再使用 `atoms-demo-*.vercel.app/**` 或 `/**` 通配符）。
- 服务端 `/auth/callback` 同步校验明确来源白名单与精确内部路径，密码重置流程仅签发绑定用户 ID 的服务端签名 HttpOnly `atoms_recovery_session` Cookie 并一次性消费，拒绝 URL 参数伪造或普通登录会话直接重置。

### 3.2.2 首位管理员受控初始化

系统默认将所有新注册与访客账号设为普通用户（`role = 'user'`），绝不自动向任意用户赋权。初始化首位管理员步骤：

1. 使用目标邮箱注册账号并完成邮箱验证（确保非匿名且 `email_confirmed_at` 非空）。
2. 在本地（已配置 `NEXT_PUBLIC_SUPABASE_URL` 与 `SUPABASE_SECRET_KEY`）执行受控提权脚本：

```bash
npm run admin:bootstrap -- --email your-verified-admin@example.com
# 或先在 .env.local 设置 ADMIN_BOOTSTRAP_EMAIL 后执行：
npm run admin:bootstrap
```

脚本调用 Postgres 事务 RPC `admin_bootstrap_with_audit`，仅对该精确小写匹配的已验证非匿名邮箱原子提升为 `admin` 并在同一事务内写入 `bootstrap_admin` 审计记录（幂等）。访问 `/admin` 与 `/api/admin/*` 时，服务端每次请求均故障安全校验登录态、启用状态与 `role === 'admin'`。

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

### 3.4 定向测试（工具校验、Agent 夹具、Supabase 事务/RLS 与第二阶段认证/后台）

```bash
# 运行全部 Vitest 定向测试（5 个套件 / 15 项测试：第一阶段 + 第二阶段）
npm test

# 或分开执行：
npm run test:unit   # 工具校验 + Agent 循环夹具 + 认证回调白名单/错误文案单测
npm run test:db     # 真实 Supabase 第一阶段事务/并发/幂等/隔离 + 第二阶段注册验证/重置/访客升级/停用恢复/RLS
```

### 3.5 浏览器端到端验收测试（覆盖第一阶段 8 项回归 + 第二阶段全部验收）

端到端测试会自动拉起本地 OpenAI 兼容 SSE 模型夹具服务（`tests/helpers/fixture-model-server.mjs`）与已构建的 Next.js 服务（端口 `3100`），通过真实 Chrome 浏览器、真实 Supabase 后端与真实 Sandpack 沙箱运行：
- `tests/e2e/workbench.spec.ts`：第一阶段 8 项验收 + 项目切换/缓存/延迟恢复回归
- `tests/e2e/phase2-auth-admin.spec.ts`：开放重定向防御、邮箱验证/登录/刷新/退出/重置密码与链接复用报错、访客原地升级（保留 UID 与原项目）及已有邮箱冲突保护、双普通账号隔离、`/admin` 权限拒绝、搜索、停用/恢复与审计记录

```bash
npm run build
CI=1 npm run test:e2e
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
