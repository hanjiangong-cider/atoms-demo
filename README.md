# Atoms Demo · 中文对话式 React 应用生成工作台

Atoms Demo 将中文需求转成可交互的 React 单页应用。用户可以试用、追加需求、查看代码和历史版本，并从任意快照恢复。第二阶段加入邮箱账号、访客原地升级和管理员后台。

- [公开 Demo · 第二阶段生产环境](https://atoms-demo-eta-virid.vercel.app)
- [第二阶段 Vercel 预览 · 需要 Vercel 授权](https://atoms-demo-hdlwuvitn-cider5.vercel.app)
- [功能演示与截图](./docs/DEMO.md) · [第一阶段开发计划](./DEVELOPMENT_PLAN.md)

第二阶段已上线。账号、后台和应用生成主流程通过了生产验证，真实邮件链路仍待验收，见[验证现状](#验证现状)。

## 1. 架构、技术选型与已实现功能

### 第三方服务

| 服务 | 项目中的用途 |
| --- | --- |
| **Vercel** | 托管生产和预览环境，运行 Next.js 页面、API 和流式生成请求。 |
| **Supabase Auth** | 管理匿名访客、邮箱注册与登录、身份绑定、验证回调和用户会话。 |
| **Supabase Postgres** | 保存项目、对话、版本、任务、配额、账号状态和审计记录，使用 RLS 与事务 RPC 约束访问及写入。 |
| **DeepSeek API** | 当前生产环境的模型服务。Next.js 服务端通过 Vercel AI SDK 的 OpenAI 兼容适配器发起流式推理与工具调用，模型可通过环境变量切换。 |
| **CodeSandbox Sandpack** | 为浏览器中的 iframe 提供打包和运行环境，根据已保存的文件快照编译 React 应用。 |
| **Resend** | 作为 Supabase Auth 的自定义 SMTP 服务，投递邮箱验证和密码重置邮件。 |
| **GitHub** | 托管源代码、迁移、测试和项目文档。 |

### 项目架构图

```mermaid
flowchart TD
    subgraph Browser["用户浏览器"]
        UI["React 工作台 / 账号界面 / 管理后台"]
        Preview["Sandpack iframe<br/>运行生成的 React 应用"]
        UI -->|"传入已保存的文件快照"| Preview
    end

    subgraph Hosting["Vercel · Next.js App Router"]
        API["项目、认证回调与管理 API"]
        Agent["Vercel AI SDK · 单 Agent<br/>读取项目 → 校验草稿 → 提交版本"]
    end

    subgraph Backend["Supabase"]
        Auth["Auth · 访客、邮箱身份与会话"]
        DB[("Postgres · RLS / 事务 RPC<br/>项目、对话、版本、配额与审计")]
    end

    Model["DeepSeek API<br/>OpenAI 兼容模型接口"]
    Bundler["CodeSandbox Sandpack 打包服务"]
    Mail["Resend · Custom SMTP"]
    Inbox["用户收件箱"]

    UI <-->|"项目请求、会话与版本"| API
    UI <-->|"中文需求与 SSE 事件"| Agent
    UI <-->|"注册、登录与邮箱绑定"| Auth
    API <-->|"验证身份及管理账号"| Auth
    API <-->|"查询与事务写入"| DB
    Agent <-->|"流式推理与工具调用"| Model
    Agent <-->|"读取工程、提交快照"| DB
    Preview <-->|"编译及运行所需资源"| Bundler
    Auth -->|"认证邮件"| Mail
    Mail -->|"投递验证或重置链接"| Inbox
    Inbox -->|"点击链接进入认证回调"| API
```

生成代码先通过服务端校验并保存成不可变快照，再交给浏览器中的 Sandpack 编译运行。工作台分别显示保存和实际渲染状态。模型与管理员凭据保留在服务端。

### 技术选型

| 层 | 技术 | 用途 |
| --- | --- | --- |
| 应用框架 | Next.js 16 App Router、React 19、TypeScript | 同一应用维护界面、认证回调和 Node.js 路由；服务端保管模型及管理凭据。 |
| 界面 | Tailwind CSS 4、Radix UI、Lucide | 复用标签页、按钮和反馈状态，支持桌面与窄屏布局。 |
| 模型与流式通信 | Vercel AI SDK 6、`@ai-sdk/react`、`@ai-sdk/openai-compatible`、Zod | 接入兼容模型，流式呈现消息和工具事件，校验工具与接口输入。 |
| 执行隔离 | Sandpack、TypeScript Compiler API | 在服务端静态检查生成文件，在浏览器的独立 iframe 中编译执行。 |
| 账号与数据 | Supabase Auth、`@supabase/ssr`、Postgres、RLS、事务 RPC | 管理匿名与邮箱会话，校验账号状态与资源归属，并在事务内维护任务、版本、配额和审计。 |
| 邮件 | Supabase Custom SMTP、Resend | 由 Supabase 发起邮箱验证、重发及重置邮件，通过项目配置的 Resend 发件身份投递。 |
| 验证与部署 | Vitest、Playwright、Vercel | 覆盖纯逻辑、真实 Supabase 集成、Chrome 浏览器回归以及预览部署。 |

### 已实现功能

- **生成工作台**：从中文需求生成 React + TypeScript 应用，可在浏览器预览和操作、继续修改、查看只读代码和真实工具调用。预览报错可携带诊断信息发起修复。
- **项目与版本**：新建草稿在首次发送后创建项目，切换时显示加载状态并复用会话内缓存。对话和版本随项目持久化。恢复旧版会创建新版本并保留历史。
- **生成约束**：单 Agent 最多 8 步，应用运行超时 120 秒，聊天路由配置为最长 180 秒。用请求 ID、基础版本、单项目运行约束、原子配额及事务保存控制重复提交和并发。
- **用户账号**：保留匿名访客。支持邮箱与密码注册、邮箱验证与重发、登录、退出、密码恢复和跨浏览器访问账户项目。访客绑定新邮箱后保留 UID 与项目归属，邮箱冲突时提示登录已有账号。
- **管理与审计**：`/admin` 支持分页、按邮箱搜索、查看验证状态与角色、停用和恢复普通账号，以及查看审计记录。角色与账号状态由服务端验证，项目 API 和数据库写入均执行账号状态及归属校验。
- **恢复与同步**：密码恢复使用带有效期、绑定用户及 Supabase 会话的不透明凭证，数据库记录凭证状态并处理并发领取。管理员变更通过每用户租约协调外部 Auth 写入，并在数据库内同事务更新状态和审计。

### 代码入口

| 模块 | 位置 |
| --- | --- |
| 工作台、登录和管理界面 | [src/components](./src/components) |
| 页面及 API | [src/app](./src/app) |
| 流式工具、模板和文件校验 | [src/lib/agent](./src/lib/agent)、[src/lib/template](./src/lib/template)、[src/lib/validation](./src/lib/validation) |
| 认证、管理与持久化 | [src/lib/auth](./src/lib/auth)、[src/lib/admin](./src/lib/admin)、[src/lib/db](./src/lib/db) |
| 数据结构与验证 | [supabase/migrations](./supabase/migrations)、[tests](./tests) |

## 2. 环境变量配置

复制 `.env.example` 为 `.env.local` 并填写本地值（已有 `.env.local` 时直接编辑，切勿覆盖或提交真实密钥）：

| 变量名 | 用途 |
| --- | --- |
| `SUPABASE_ACCESS_TOKEN` | Supabase Management API 令牌，供 `npm run db:migrate` 与 `npm run auth:configure` 使用，非公开 key |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 项目 URL（如 `https://<ref>.supabase.co`） |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase 公开 Publishable / Anon Key（配合 RLS 使用） |
| `SUPABASE_SECRET_KEY` | 仅服务端使用的 Supabase Secret / Service Role 密钥（用于 `/admin` 与账号状态校验，绝不暴露至浏览器） |
| `NEXT_PUBLIC_APP_URL` | 站点规范访问地址，用于认证回调白名单 |
| `ALLOWED_AUTH_ORIGINS` | 可选的精确来源列表，逗号分隔，例如经过授权的预览域名 |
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

也可直接将上述四个迁移 SQL 按序粘贴至 Supabase SQL Editor 执行，并确保在 Supabase Authentication → Providers/Settings 中启用 **Email**（关闭自动确认 `mailer_autoconfirm=false`）、**Anonymous Sign-Ins** 与 **Manual Linking**（`security_manual_linking_enabled=true`，访客原地绑定邮箱所必需）。

### 3.2.1 认证邮件（Resend Custom SMTP）与允许回调地址配置

在 `.env.local` 中配置全新的（轮换后的）`RESEND_API_KEY`、已完成域名验证的 `RESEND_FROM_EMAIL`、`RESEND_FROM_NAME` 与 `NEXT_PUBLIC_APP_URL`（如需临时允许特定预览域名可额外设置 `ALLOWED_AUTH_ORIGINS`）后，运行：

```bash
npm run auth:configure
```

该脚本会先读取现有 Supabase Auth 配置以保留既有设置，再通过 Supabase Management API 配置：
- **Custom SMTP（Resend）**：当提供 `RESEND_API_KEY` 与 `RESEND_FROM_EMAIL` 时，配置 Host `smtp.resend.com`、Port `465`、Username `resend`、Password `RESEND_API_KEY`、Sender `RESEND_FROM_EMAIL`；未提供时保留现有 SMTP 配置不覆盖。
- **访客原地升级支持**：开启 `security_manual_linking_enabled = true`、`external_email_enabled = true`、`external_anonymous_users_enabled = true`、`mailer_autoconfirm = false`，并关闭 `mailer_secure_email_change_enabled = false`（避免 Supabase Auth 在匿名用户无旧邮箱时触发 `Email address "" is invalid` 的双确认已知问题）。
- **严格的非通配回调地址白名单（`uri_allow_list`）**：仅为明确可信来源（`https://atoms-demo-eta-virid.vercel.app`、`NEXT_PUBLIC_APP_URL`、可选 `ALLOWED_AUTH_ORIGINS` 以及本地开发/测试固定端口 `http://localhost:3000`、`http://127.0.0.1:3000`、`http://127.0.0.1:3100`）配置精确回调路径 `/auth/callback` 与 `/auth/reset-password`（不再使用 `atoms-demo-*.vercel.app/**` 或 `/**` 通配符）。
- 服务端 `/auth/callback` 同步校验明确来源白名单与精确内部路径，密码重置校验恢复回调后发放短期 HttpOnly Cookie。数据库保存凭证哈希、用户 ID、认证会话 ID 与消费状态。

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
# 运行全部 Vitest 定向测试（6 个套件 / 28 项测试：第一阶段 + 第二阶段）
npm test

# 或分开执行：
npm run test:unit   # 工具校验 + Agent 循环夹具 + 认证回调白名单/错误文案单测
npm run test:db     # 真实 Supabase 第一阶段事务/并发/幂等/隔离 + 第二阶段注册验证/重置/访客升级/停用恢复/RLS
```

### 3.5 浏览器端到端回归测试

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

### 验证现状

生产运行提交 `23bda51`。该提交的独立复验通过了依赖安装、类型检查、生产构建、Vitest 28/28 和 Playwright 3/3。自动化使用真实 Supabase、模型流夹具和 Sandpack。认证链接由 Supabase 生成，用于覆盖验证、重置、访客升级提交和后台权限。

生产浏览器验证已通过：

- 两个已验证的邮箱账号均可登录，刷新后会话保留。退出后，账号接口返回 `401`。
- 两个账号分别创建验收项目，各自列表只显示自己的项目，读取对方项目返回 `404`。
- 管理员可搜索、停用和恢复普通账号。停用期间现有会话无法访问项目，恢复后可重新登录。停用和恢复均有审计记录。
- 真实模型生成了计数器，保存为 `v2` 后在浏览器中完成渲染和交互。

仍待验证：

- **真实邮件链路**：生产已配置 Resend Custom SMTP。两次密码重置邮件请求均返回 `429 over_email_send_rate_limit`，该 Supabase 项目在测试时设为每小时 2 封。收件箱送达、邮件内 PKCE 回调、新用户注册验证和访客邮箱升级尚未完成生产验收。
- **异常状态一致性**：密码更新结果不确定、消费确认写入失败，以及外部 Auth 更新超出租约有效期的异常场景仍需处理。

## 5. 已知限制与后续扩展方向

### 已知限制

- **生成应用范围**：仅限浏览器端 React + TypeScript + 普通 CSS 单页应用（最多 12 个可编辑文件、总大小不超过 128 KB），禁止安装第三方 npm 包、URL 外部导入或服务端代码执行。
- **访客身份限制**：访客升级为邮箱账号后可跨浏览器访问项目。仍为匿名时，清除浏览器会话或更换设备后无法恢复访问。
- **生成应用内业务数据**：默认使用 React 组件状态保存，不自动为生成应用分配云端业务数据库或跨设备数据同步。
- **Sandpack 外部依赖**：浏览器预览依赖外部 Sandpack 打包服务；若网络不可达，界面会明确显示「预览资源不可达」与重载入口，不会误报为就绪。
- **暂未实现项**：多智能体协作、MCP 管理、动态 Skill 加载、手动代码编辑、代码打包导出及生成应用独立发布。

### 后续扩展方向

1. **更多登录方式**：在已实现的邮箱绑定基础上扩展 OAuth。
2. **代码编辑与导出**：在只读代码面板基础上增加受控手动编辑（走同一校验与版本快照链路）及 ZIP/GitHub 导出。
3. **自托管 Sandpack Bundler**：消除对公共打包服务的网络依赖，提升国内访问稳定性与加载速度。
4. **更细粒度的版本对比**：在版本面板提供相邻版本的行级 Diff 视图。
