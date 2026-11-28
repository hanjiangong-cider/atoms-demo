export const FIXED_TEMPLATE_FILES: Readonly<Record<string, string>> = Object.freeze({
  "/package.json": JSON.stringify(
    {
      name: "atoms-generated-app",
      version: "1.0.0",
      private: true,
      main: "/index.tsx",
      dependencies: {
        react: "^18.3.1",
        "react-dom": "^18.3.1",
      },
      devDependencies: {
        "@types/react": "^18.3.12",
        "@types/react-dom": "^18.3.1",
        typescript: "^5.6.3",
      },
    },
    null,
    2
  ),
  "/public/index.html": `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Atoms 预览应用</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`,
  "/tsconfig.json": JSON.stringify(
    {
      compilerOptions: {
        target: "ES2020",
        lib: ["DOM", "DOM.Iterable", "ES2020"],
        jsx: "react-jsx",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        esModuleInterop: true,
        skipLibCheck: true,
      },
      include: ["**/*.ts", "**/*.tsx"],
    },
    null,
    2
  ),
  "/index.tsx": `import React, { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
`,
});

export const INITIAL_EDITABLE_FILES: Record<string, string> = {
  "/App.tsx": `import React from "react";
import "./styles.css";

export default function App() {
  return (
    <main className="starter-shell">
      <div className="starter-card">
        <span className="starter-badge">Atoms 预览工作区</span>
        <h1>准备就绪</h1>
        <p>
          在左侧对话栏输入你的应用想法，Agent 会自动生成 React + TypeScript 代码，并在完整保存版本后渲染到这里。
        </p>
      </div>
    </main>
  );
}
`,
  "/styles.css": `* {
  box-sizing: border-box;
}

html,
body,
#root {
  margin: 0;
  padding: 0;
  min-height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  background: #0b0f17;
  color: #e5e7eb;
}

.starter-shell {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.starter-card {
  max-width: 440px;
  width: 100%;
  background: rgba(17, 24, 39, 0.88);
  border: 1px solid rgba(148, 163, 184, 0.22);
  border-radius: 16px;
  padding: 28px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
}

.starter-badge {
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  color: #93c5fd;
  background: rgba(59, 130, 246, 0.16);
  border: 1px solid rgba(59, 130, 246, 0.35);
  border-radius: 999px;
  padding: 4px 10px;
  margin-bottom: 14px;
}

.starter-card h1 {
  margin: 0 0 10px;
  font-size: 22px;
  color: #f8fafc;
}

.starter-card p {
  margin: 0;
  line-height: 1.65;
  font-size: 14px;
  color: #94a3b8;
}
`,
};

export const EXAMPLE_PROMPTS = [
  {
    id: "reading-list",
    title: "个人读书清单",
    description: "添加书目、切换想读/在读/已读状态、按状态筛选和搜索",
    prompt:
      "帮我做一个中文个人读书清单应用：支持输入书名添加书籍，支持在「想读」「在读」「已读」状态间切换，支持按状态筛选与关键词搜索，并展示各状态数量统计。",
  },
  {
    id: "pomodoro-todo",
    title: "番茄钟与待办看板",
    description: "25 分钟专注倒计时、暂停重置、任务勾选与专注次数统计",
    prompt:
      "帮我做一个番茄钟与待办工作台：左侧有 25 分钟专注 / 5 分钟休息倒计时（支持开始、暂停、重置和完成计数），右侧有待办任务列表（支持新增、标记完成、删除和筛选未完成任务）。",
  },
  {
    id: "trip-budget",
    title: "旅行预算分摊器",
    description: "按交通/住宿/餐饮分类记账，自动计算总花费和每人均摊",
    prompt:
      "帮我做一个旅行预算分摊计算器：支持设置同行人数与总预算，支持按「交通」「住宿」「餐饮」「门票」分类添加消费记录，实时展示总支出、剩余预算、人均花费和分类占比条。",
  },
] as const;
