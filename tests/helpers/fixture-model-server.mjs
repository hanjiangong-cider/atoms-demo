import http from "node:http";

/**
 * Deterministic OpenAI-compatible SSE fixture server for CI & Playwright E2E tests.
 * Speaks the real OpenAI Chat Completions streaming protocol (data: {...}\n\n)
 * so @ai-sdk/openai-compatible + Vercel AI SDK streamText + tool loop are exercised end-to-end.
 */

const READING_LIST_V1_APP = `import React, { useState } from "react";
import "./styles.css";

type BookStatus = "想读" | "在读" | "已读";

interface Book {
  id: string;
  title: string;
  status: BookStatus;
}

const NEXT_STATUS: Record<BookStatus, BookStatus> = {
  想读: "在读",
  在读: "已读",
  已读: "想读",
};

export default function App() {
  const [books, setBooks] = useState<Book[]>([
    { id: "b1", title: "三体", status: "已读" },
    { id: "b2", title: "置身事内", status: "在读" },
    { id: "b3", title: "设计心理学", status: "想读" },
  ]);
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState<"全部" | BookStatus>("全部");

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    setBooks((prev) => [{ id: String(Date.now()), title: t, status: "想读" }, ...prev]);
    setTitle("");
  };

  const toggleStatus = (id: string) => {
    setBooks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, status: NEXT_STATUS[b.status] } : b))
    );
  };

  const filtered = filter === "全部" ? books : books.filter((b) => b.status === filter);

  return (
    <main className="app-shell theme-light" data-theme="light">
      <div className="card">
        <header className="header">
          <h1>个人读书清单</h1>
          <p className="subtitle">共 {books.length} 本书 · 已读 {books.filter((b) => b.status === "已读").length} 本</p>
        </header>

        <form className="add-form" onSubmit={handleAdd}>
          <input
            aria-label="书名"
            placeholder="输入书名，例如：人类简史"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <button type="submit">添加书籍</button>
        </form>

        <div className="filters" role="group" aria-label="状态筛选">
          {(["全部", "想读", "在读", "已读"] as const).map((st) => (
            <button
              key={st}
              type="button"
              className={filter === st ? "filter-btn active" : "filter-btn"}
              aria-pressed={filter === st}
              onClick={() => setFilter(st)}
            >
              {st}
            </button>
          ))}
        </div>

        <ul className="book-list">
          {filtered.map((book) => (
            <li key={book.id} className="book-item">
              <div className="book-info">
                <strong className="book-title">{book.title}</strong>
              </div>
              <button
                type="button"
                className="status-btn"
                onClick={() => toggleStatus(book.id)}
              >
                {book.status}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
`;

const READING_LIST_LIGHT_CSS = `* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
.app-shell.theme-light { min-height: 100vh; background: #f8fafc; color: #0f172a; padding: 24px; }
.card { max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 24px; box-shadow: 0 10px 25px rgba(15, 23, 42, 0.06); }
.header h1 { margin: 0 0 6px; font-size: 22px; }
.subtitle { margin: 0 0 16px; font-size: 13px; color: #64748b; }
.add-form { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
.add-form input { flex: 1; min-width: 140px; padding: 9px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; }
.add-form button { padding: 9px 16px; border: none; border-radius: 8px; background: #4f46e5; color: #fff; font-weight: 600; cursor: pointer; }
.filters { display: flex; gap: 8px; margin-bottom: 16px; }
.filter-btn { padding: 6px 12px; border-radius: 999px; border: 1px solid #cbd5e1; background: #f1f5f9; color: #334155; cursor: pointer; font-size: 13px; }
.filter-btn.active { background: #4f46e5; border-color: #4f46e5; color: #fff; }
.book-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.book-item { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border: 1px solid #e2e8f0; border-radius: 12px; background: #f8fafc; }
.book-info { display: flex; flex-direction: column; gap: 2px; }
.book-author { font-size: 12px; color: #64748b; }
.status-btn { padding: 6px 12px; border-radius: 8px; border: 1px solid #c7d2fe; background: #eef2ff; color: #3730a3; font-size: 12px; font-weight: 600; cursor: pointer; }
`;

const READING_LIST_AUTHOR_APP = `import React, { useState } from "react";
import "./styles.css";

type BookStatus = "想读" | "在读" | "已读";

interface Book {
  id: string;
  title: string;
  author: string;
  status: BookStatus;
}

const NEXT_STATUS: Record<BookStatus, BookStatus> = {
  想读: "在读",
  在读: "已读",
  已读: "想读",
};

export default function App() {
  const [books, setBooks] = useState<Book[]>([
    { id: "b1", title: "三体", author: "刘慈欣", status: "已读" },
    { id: "b2", title: "置身事内", author: "兰小欢", status: "在读" },
    { id: "b3", title: "设计心理学", author: "唐·诺曼", status: "想读" },
  ]);
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [filter, setFilter] = useState<"全部" | BookStatus>("全部");

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    setBooks((prev) => [
      { id: String(Date.now()), title: t, author: author.trim() || "佚名", status: "想读" },
      ...prev,
    ]);
    setTitle("");
    setAuthor("");
  };

  const toggleStatus = (id: string) => {
    setBooks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, status: NEXT_STATUS[b.status] } : b))
    );
  };

  const filtered = filter === "全部" ? books : books.filter((b) => b.status === filter);

  return (
    <main className="app-shell theme-light" data-theme="light">
      <div className="card">
        <header className="header">
          <h1>个人读书清单</h1>
          <p className="subtitle">共 {books.length} 本书 · 已读 {books.filter((b) => b.status === "已读").length} 本</p>
        </header>

        <form className="add-form" onSubmit={handleAdd}>
          <input
            aria-label="书名"
            placeholder="输入书名"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            aria-label="作者"
            placeholder="输入作者"
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
          />
          <button type="submit">添加书籍</button>
        </form>

        <div className="filters" role="group" aria-label="状态筛选">
          {(["全部", "想读", "在读", "已读"] as const).map((st) => (
            <button
              key={st}
              type="button"
              className={filter === st ? "filter-btn active" : "filter-btn"}
              aria-pressed={filter === st}
              onClick={() => setFilter(st)}
            >
              {st}
            </button>
          ))}
        </div>

        <ul className="book-list">
          {filtered.map((book) => (
            <li key={book.id} className="book-item">
              <div className="book-info">
                <strong className="book-title">{book.title}</strong>
                <span className="book-author">作者：{book.author}</span>
              </div>
              <button
                type="button"
                className="status-btn"
                onClick={() => toggleStatus(book.id)}
              >
                {book.status}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
`;

const READING_LIST_DARK_APP = READING_LIST_AUTHOR_APP.replace(
  'className="app-shell theme-light" data-theme="light"',
  'className="app-shell theme-dark" data-theme="dark"'
);

const READING_LIST_DARK_CSS = `* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; background: #090d16; color: #f1f5f9; }
.app-shell.theme-dark { min-height: 100vh; background: #090d16; color: #f1f5f9; padding: 24px; }
.card { max-width: 640px; margin: 0 auto; background: #111827; border: 1px solid #263248; border-radius: 16px; padding: 24px; box-shadow: 0 20px 40px rgba(0, 0, 0, 0.45); }
.header h1 { margin: 0 0 6px; font-size: 22px; color: #f8fafc; }
.subtitle { margin: 0 0 16px; font-size: 13px; color: #94a3b8; }
.add-form { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
.add-form input { flex: 1; min-width: 140px; padding: 9px 12px; border: 1px solid #334155; background: #0b1220; color: #f8fafc; border-radius: 8px; font-size: 14px; }
.add-form button { padding: 9px 16px; border: none; border-radius: 8px; background: #6366f1; color: #fff; font-weight: 600; cursor: pointer; }
.filters { display: flex; gap: 8px; margin-bottom: 16px; }
.filter-btn { padding: 6px 12px; border-radius: 999px; border: 1px solid #334155; background: #1e293b; color: #cbd5e1; cursor: pointer; font-size: 13px; }
.filter-btn.active { background: #6366f1; border-color: #6366f1; color: #fff; }
.book-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.book-item { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border: 1px solid #263248; border-radius: 12px; background: #0f172a; }
.book-info { display: flex; flex-direction: column; gap: 2px; }
.book-author { font-size: 12px; color: #94a3b8; }
.status-btn { padding: 6px 12px; border-radius: 8px; border: 1px solid #4f46e5; background: rgba(99, 102, 241, 0.2); color: #c7d2fe; font-size: 12px; font-weight: 600; cursor: pointer; }
`;

const BROKEN_COMPILE_APP = `import React from "react";
import "./styles.css";

export default function App() {
  // Valid syntax for AST parse, triggers runtime/compile error in Sandpack preview
  const broken: any = undefined;
  return (
    <main>
      <h1>{broken.nonExistentMethod()}</h1>
    </main>
  );
}
`;

const SECOND_PROJECT_APP = `import React, { useState } from "react";
import "./styles.css";

export default function App() {
  const [count, setCount] = useState(0);
  return (
    <main className="counter-shell">
      <div className="counter-card">
        <h1>独立计数器项目</h1>
        <p data-testid="counter-value">当前计数：{count}</p>
        <button type="button" onClick={() => setCount((c) => c + 1)}>
          增加 1
        </button>
      </div>
    </main>
  );
}
`;

const SECOND_PROJECT_CSS = `body { margin: 0; background: #0b1120; color: #f8fafc; font-family: sans-serif; }
.counter-shell { min-height: 100vh; display: flex; align-items: center; justify-content: center; }
.counter-card { background: #1e293b; padding: 24px; border-radius: 16px; text-align: center; }
button { background: #10b981; color: #fff; border: 0; border-radius: 8px; padding: 8px 16px; cursor: pointer; }
`;

function sendSseChunks(res, chunks) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  for (const chunk of chunks) {
    res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  }
  res.write("data: [DONE]\n\n");
  res.end();
}

function makeToolCallChunks(callId, name, argsObj) {
  const id = `chatcmpl_${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  const argsJson = JSON.stringify(argsObj);
  return [
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: "fixture-model",
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: callId,
                type: "function",
                function: { name, arguments: "" },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: "fixture-model",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                function: { arguments: argsJson },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: "fixture-model",
      choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
    },
  ];
}

function makeTextChunks(text) {
  const id = `chatcmpl_${Date.now()}`;
  const created = Math.floor(Date.now() / 1000);
  return [
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: "fixture-model",
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    },
    {
      id,
      object: "chat.completion.chunk",
      created,
      model: "fixture-model",
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    },
  ];
}

function getLatestUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      const c = messages[i].content;
      if (typeof c === "string") return c;
      if (Array.isArray(c)) {
        return c.map((p) => p?.text || "").join("\n");
      }
    }
  }
  return "";
}

function getToolHistory(messages) {
  // Count tool results since the latest user message
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  const afterUser = messages.slice(lastUserIdx + 1);
  const toolResults = afterUser.filter((m) => m.role === "tool");
  return { toolResults };
}

export function createFixtureModelServer() {
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const bodyChunks = [];
    for await (const chunk of req) {
      bodyChunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(bodyChunks).toString("utf8"));
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const prompt = getLatestUserText(messages);
    const { toolResults } = getToolHistory(messages);
    const availableTools = (body.tools || []).map((t) => t?.function?.name);

    // Special test triggers
    if (prompt.includes("[TRIGGER_AUTH_ERROR]")) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
      return;
    }

    if (prompt.includes("[TRIGGER_RATE_LIMIT]")) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Rate limit exceeded" } }));
      return;
    }

    if (prompt.includes("[TRIGGER_STEP_LIMIT]")) {
      // Always try read_project or invalid write_files until step limit hits
      if (availableTools.includes("read_project") && toolResults.length === 0) {
        sendSseChunks(res, makeToolCallChunks(`call_${Date.now()}`, "read_project", {}));
        return;
      }
      sendSseChunks(
        res,
        makeToolCallChunks(`call_${Date.now()}`, "write_files", {
          files: [{ path: "/App.tsx", content: `import axios from "axios"; export default function App() { return <div />; }` }],
        })
      );
      return;
    }

    // Step 1: read_project
    if (toolResults.length === 0) {
      sendSseChunks(res, makeToolCallChunks(`call_read_${Date.now()}`, "read_project", {}));
      return;
    }

    // Optional self-correction test
    if (prompt.includes("[TRIGGER_VALIDATION_RETRY]") && toolResults.length === 1) {
      sendSseChunks(
        res,
        makeToolCallChunks(`call_bad_${Date.now()}`, "write_files", {
          files: [{ path: "/App.tsx", content: `import axios from "axios"; export default function App() { return <div>bad</div>; }` }],
        })
      );
      return;
    }

    // Check if save_version already happened
    const hasSaved = toolResults.some((tr) => {
      const content = typeof tr.content === "string" ? tr.content : JSON.stringify(tr.content);
      return content.includes('"versionId"') && content.includes('"ok":true');
    });

    if (hasSaved || availableTools.length === 0) {
      let summaryMsg = "已完成应用更新并保存新版本，请在右侧预览区体验。";
      if (prompt.includes("修复") || prompt.includes("编译错误")) {
        summaryMsg = "已定位并修复运行时/编译错误，保存了新的稳定版本。";
      } else if (prompt.includes("深色主题")) {
        summaryMsg = "已将读书清单切换为深色主题，并完整保留书名、作者、添加、状态切换与筛选功能。";
      } else if (prompt.includes("作者")) {
        summaryMsg = "已为读书清单增加作者输入与展示字段，原有添加、状态切换和筛选功能均完整保留。";
      } else if (prompt.includes("读书清单")) {
        summaryMsg = "已生成中文个人读书清单应用，支持添加书籍、切换想读/在读/已读状态以及按状态筛选。";
      } else if (prompt.includes("计数器")) {
        summaryMsg = "已生成独立计数器应用。";
      }
      sendSseChunks(res, makeTextChunks(summaryMsg));
      return;
    }

    // Check if write_files succeeded in last tool result
    const lastResultStr =
      typeof toolResults[toolResults.length - 1]?.content === "string"
        ? toolResults[toolResults.length - 1].content
        : JSON.stringify(toolResults[toolResults.length - 1]?.content ?? "");
    const writeSucceeded =
      lastResultStr.includes('"ok":true') && lastResultStr.includes('"modifiedPaths"');

    if (writeSucceeded && availableTools.includes("save_version")) {
      let summary = "更新应用代码";
      if (prompt.includes("修复") || prompt.includes("编译错误")) {
        summary = "修复预览错误并恢复读书清单功能";
      } else if (prompt.includes("[TRIGGER_BROKEN_PREVIEW]")) {
        summary = "引入待修复的预览错误版本";
      } else if (prompt.includes("深色主题")) {
        summary = "切换为深色主题并保留全部功能";
      } else if (prompt.includes("作者")) {
        summary = "增加作者字段与作者展示";
      } else if (prompt.includes("读书清单")) {
        summary = "创建个人读书清单应用";
      } else if (prompt.includes("计数器")) {
        summary = "创建独立计数器应用";
      } else if (prompt.includes("搜索") || prompt.includes("恢复后")) {
        summary = "基于恢复版本追加优化";
      }

      sendSseChunks(
        res,
        makeToolCallChunks(`call_save_${Date.now()}`, "save_version", { summary })
      );
      return;
    }

    // Otherwise execute write_files based on prompt
    let filesToWrite = [
      { path: "/App.tsx", content: READING_LIST_V1_APP },
      { path: "/styles.css", content: READING_LIST_LIGHT_CSS },
    ];

    if (prompt.includes("[TRIGGER_BROKEN_PREVIEW]")) {
      filesToWrite = [
        { path: "/App.tsx", content: BROKEN_COMPILE_APP },
        { path: "/styles.css", content: READING_LIST_DARK_CSS },
      ];
    } else if (prompt.includes("修复") || prompt.includes("编译错误")) {
      filesToWrite = [
        { path: "/App.tsx", content: READING_LIST_DARK_APP },
        { path: "/styles.css", content: READING_LIST_DARK_CSS },
      ];
    } else if (prompt.includes("深色主题")) {
      filesToWrite = [
        { path: "/App.tsx", content: READING_LIST_DARK_APP },
        { path: "/styles.css", content: READING_LIST_DARK_CSS },
      ];
    } else if (prompt.includes("作者")) {
      filesToWrite = [
        { path: "/App.tsx", content: READING_LIST_AUTHOR_APP },
        { path: "/styles.css", content: READING_LIST_LIGHT_CSS },
      ];
    } else if (prompt.includes("计数器")) {
      filesToWrite = [
        { path: "/App.tsx", content: SECOND_PROJECT_APP },
        { path: "/styles.css", content: SECOND_PROJECT_CSS },
      ];
    } else if (prompt.includes("恢复后") || prompt.includes("备注")) {
      filesToWrite = [
        {
          path: "/App.tsx",
          content: READING_LIST_V1_APP.replace(
            "个人读书清单",
            "个人读书清单（已继续迭代）"
          ),
        },
        { path: "/styles.css", content: READING_LIST_LIGHT_CSS },
      ];
    }

    sendSseChunks(
      res,
      makeToolCallChunks(`call_write_${Date.now()}`, "write_files", {
        files: filesToWrite,
      })
    );
  });

  return server;
}

// Allow running standalone via `node tests/helpers/fixture-model-server.mjs [port]`
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.argv[2] || process.env.FIXTURE_MODEL_PORT || 4123);
  const server = createFixtureModelServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`Fixture OpenAI-compatible server listening on http://127.0.0.1:${port}/v1`);
  });
}
