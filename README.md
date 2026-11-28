# Atoms Demo

基于 Vercel AI SDK 的 React 应用生成工作台。目前处于开发规划阶段，尚未实现可运行应用。

## 开发计划

详见 [DEVELOPMENT_PLAN.md](./DEVELOPMENT_PLAN.md)。

计划技术栈：Next.js、TypeScript、Vercel AI SDK、Sandpack、Supabase，以及 Vercel 托管。

## 本地配置

复制 `.env.example` 为 `.env.local`，在本地填写配置。已有 `.env.local` 时直接编辑，避免覆盖。

- `SUPABASE_ACCESS_TOKEN`：Supabase 管理接口访问令牌，不是应用公开 API key。
- `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`：应用所需的项目配置。
- `VERCEL_SIGNING_KEY`：按提供的用途保存，不视为 Vercel 部署 API token。
- `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_ID`：支持流式工具调用的模型服务配置。

`.env.local` 已被 Git 忽略。真实密钥、数据库密码和部署令牌不得提交；仓库只包含空值配置示例。Git 忽略规则不提供磁盘加密。
