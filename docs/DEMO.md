# Atoms Demo 功能演示说明

以下演示素材由真实浏览器端到端验收（`CAPTURE_DEMO=1 npm run test:e2e`）在连接真实 Supabase Anonymous Auth / Postgres / RLS 与 Sandpack 浏览器沙箱的环境下采集，覆盖生成、预览操作、追加修改、刷新/重开恢复、版本回退及编译错误修复流程。

> 说明：由于当前环境未配置真实模型服务凭据（`MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_ID`），本演示通过标准 OpenAI 兼容 SSE 测试夹具服务（`tests/helpers/fixture-model-server.mjs`）驱动真实的 `@ai-sdk/openai-compatible` + Vercel AI SDK `streamText` 工具循环完成采集。配置真实模型环境变量后，工作台直接调用真实模型服务，无任何静默模拟兜底。

## 1. 生成应用与 Sandpack 实时操作

输入现场编写的中文读书清单需求后，Agent 按 `read_project → write_files → save_version` 顺序执行并展示真实工具卡片；提交快照 `v2` 后，顶部独立显示 `代码已保存 · v2` 与 `预览已就绪`，并在右侧 Sandpack 预览中完成新增书目、切换「在读」状态与按状态筛选：

![生成读书清单并在 Sandpack 预览中操作](./demo/01-reading-list-generated.png)

## 2. 连续追加「增加作者字段」与「改成深色主题」

依次追加两轮需求后生成 `v3`、`v4`，右侧预览切换为深色主题并展示作者输入框与作者字段，原有添加、状态切换与筛选功能全部保持可操作：

![增加作者字段与深色主题](./demo/02-author-and-dark-theme.png)

## 3. 刷新与关闭重开后恢复

刷新页面并在同一浏览器存储上下文中关闭重开后，自动恢复原访客会话、项目列表、历史对话（含工具执行记录）及最新深色版本 `v4` 的实时预览：

![刷新与关闭重开后恢复](./demo/03-reloaded-restored-session.png)

## 4. 多项目切换与版本回退（保留完整历史）

新建第二个独立项目（计数器）并切回读书清单后两项目内容完全隔离；在版本面板恢复 `v2` 生成新不可变快照 `v5`（标记 `版本恢复`），完整保留 `v1`–`v5` 全部历史，并可继续基于 `v5` 追加迭代：

![版本历史与回退快照](./demo/04-version-history-and-rollback.png)

## 5. 编译/运行错误检测与一键修复

当代码在 Sandpack 预览中报错时，顶部分离显示 `代码已保存 · v7` 与 `预览编译失败`，清晰呈现错误堆栈与「修复错误」「重载预览」「查看版本回退」入口；点击「修复错误」后 Agent 自动读取当前代码并生成修复后的新版本 `v8` 恢复预览：

![预览报错与修复入口](./demo/05-compile-error-detected.png)
