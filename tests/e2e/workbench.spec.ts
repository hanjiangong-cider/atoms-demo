import fs from "node:fs";
import path from "node:path";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";

const CAPTURE_DEMO = process.env.CAPTURE_DEMO === "1";
const DEMO_DIR = path.join(process.cwd(), "docs", "demo");

async function maybeCapture(page: Page, filename: string) {
  if (!CAPTURE_DEMO) return;
  fs.mkdirSync(DEMO_DIR, { recursive: true });
  await page.screenshot({ path: path.join(DEMO_DIR, filename) });
}

function getSandpackFrame(page: Page): FrameLocator {
  return page.frameLocator(".sp-preview-iframe").first();
}

async function waitForPreviewReady(page: Page) {
  await expect(page.getByTestId("preview-status-badge")).toContainText("预览已就绪", {
    timeout: 45_000,
  });
}

async function sendPromptAndWaitForVersion(
  page: Page,
  prompt: string,
  expectedVersionLabel: string
) {
  const input = page.getByTestId("chat-input");
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.fill(prompt);
  await page.getByTestId("chat-send-btn").click();

  await expect(page.getByTestId("save-status-badge")).toContainText(
    `代码已保存 · ${expectedVersionLabel}`,
    { timeout: 45_000 }
  );
  await expect(page.getByTestId("chat-input")).toBeEnabled({ timeout: 30_000 });
}

test.describe("Atoms Demo 8-Criteria Acceptance Suite", () => {
  test("Criteria 1-8: generate, incremental edits, reload persistence, multi-project isolation, restore, compile error repair, failure & idempotency, visitor isolation", async ({
    browser,
    context,
    page,
  }) => {
    // ---------------------------------------------------------
    // Criterion 0 & 1: Example prompts only fill input; generate reading list & operate in Sandpack preview
    // ---------------------------------------------------------
    await page.goto("/");
    await expect(page.getByTestId("example-prompts")).toBeVisible({ timeout: 30_000 });

    // Clicking example prompt must ONLY fill input, NOT auto-send
    await page.getByTestId("example-prompt-reading-list").click();
    await expect(page.getByTestId("chat-input")).not.toHaveValue("");
    await expect(page.getByTestId("chat-message-user")).toHaveCount(0);

    // Replace with custom on-the-spot reading list prompt (Criterion 1)
    await sendPromptAndWaitForVersion(
      page,
      "现场需求：做一个中文读书清单应用，支持添加书目、切换阅读状态以及按状态筛选。",
      "v2"
    );

    // Real tool cards should be rendered
    await expect(page.getByTestId("tool-card-read_project").last()).toBeVisible();
    await expect(page.getByTestId("tool-card-write_files").last()).toBeVisible();
    await expect(page.getByTestId("tool-card-save_version").last()).toBeVisible();

    await waitForPreviewReady(page);
    const frame = getSandpackFrame(page);

    // Verify reading list renders and is interactive inside Sandpack iframe
    await expect(frame.getByRole("heading", { name: "个人读书清单" })).toBeVisible({
      timeout: 30_000,
    });
    await frame.getByLabel("书名").fill("深入理解计算机系统");
    await frame.getByRole("button", { name: "添加书籍" }).click();
    await expect(frame.getByText("深入理解计算机系统")).toBeVisible();

    // Toggle status of newly added book (想读 -> 在读)
    const newBookRow = frame.locator(".book-item", { hasText: "深入理解计算机系统" });
    await expect(newBookRow.getByRole("button", { name: "想读" })).toBeVisible();
    await newBookRow.getByRole("button", { name: "想读" }).click();
    await expect(newBookRow.getByRole("button", { name: "在读" })).toBeVisible();

    // Filter by 在读
    await frame.getByRole("button", { name: "在读", exact: true }).first().click();
    await expect(frame.getByText("深入理解计算机系统")).toBeVisible();
    await expect(frame.getByText("设计心理学")).toHaveCount(0);
    await maybeCapture(page, "01-reading-list-generated.png");
    await frame.getByRole("button", { name: "全部", exact: true }).click();

    // Capture first project ID from localStorage
    const project1Id = await page.evaluate(() =>
      window.localStorage.getItem("atoms-demo:last-project-id")
    );
    expect(project1Id).toBeTruthy();

    // ---------------------------------------------------------
    // Criterion 2: Sequential edits "增加作者字段" then "改成深色主题" preserving all features
    // ---------------------------------------------------------
    await sendPromptAndWaitForVersion(page, "增加作者字段", "v3");
    await waitForPreviewReady(page);

    await expect(frame.getByLabel("作者")).toBeVisible({ timeout: 30_000 });
    await frame.getByLabel("书名").fill("架构整洁之道");
    await frame.getByLabel("作者").fill("罗伯特·马丁");
    await frame.getByRole("button", { name: "添加书籍" }).click();
    await expect(frame.getByText("架构整洁之道")).toBeVisible();
    await expect(frame.getByText("作者：罗伯特·马丁")).toBeVisible();

    await sendPromptAndWaitForVersion(page, "改成深色主题", "v4");
    await waitForPreviewReady(page);

    await expect(frame.locator('[data-theme="dark"]')).toBeVisible({ timeout: 30_000 });
    await expect(frame.getByLabel("书名")).toBeVisible();
    await expect(frame.getByLabel("作者")).toBeVisible();
    await frame.getByLabel("书名").fill("代码大全");
    await frame.getByLabel("作者").fill("史蒂夫·迈克康奈尔");
    await frame.getByRole("button", { name: "添加书籍" }).click();
    await expect(frame.getByText("代码大全")).toBeVisible();
    await expect(frame.getByText("作者：史蒂夫·迈克康奈尔")).toBeVisible();
    await maybeCapture(page, "02-author-and-dark-theme.png");

    // ---------------------------------------------------------
    // Criterion 3: Refresh AND close/reopen tab in same browser context recovers project, chat & code
    // ---------------------------------------------------------
    await page.reload();
    await expect(page.getByTestId("save-status-badge")).toContainText("代码已保存 · v4", {
      timeout: 30_000,
    });
    await expect(page.getByText("改成深色主题", { exact: true })).toBeVisible();
    await waitForPreviewReady(page);
    await expect(frame.locator('[data-theme="dark"]')).toBeVisible({ timeout: 30_000 });

    // Close page and reopen a brand new page in the same browser context (simulating browser close & reopen with preserved storage)
    const storageState = await context.storageState();
    const reopenedContext = await browser.newContext({ storageState });
    const reopenedPage = await reopenedContext.newPage();
    await reopenedPage.goto("/");
    await expect(reopenedPage.getByTestId("save-status-badge")).toContainText(
      "代码已保存 · v4",
      { timeout: 30_000 }
    );
    await expect(reopenedPage.getByText("增加作者字段", { exact: true })).toBeVisible();
    await waitForPreviewReady(reopenedPage);
    const reopenedFrame = getSandpackFrame(reopenedPage);
    await expect(reopenedFrame.locator('[data-theme="dark"]')).toBeVisible({
      timeout: 30_000,
    });
    await maybeCapture(reopenedPage, "03-reloaded-restored-session.png");

    // ---------------------------------------------------------
    // Criterion 4: Create second project & switch back to first -> no cross-contamination
    // ---------------------------------------------------------
    await reopenedPage.getByTestId("new-project-btn").click();
    await expect(reopenedPage.getByTestId("example-prompts")).toBeVisible();
    await sendPromptAndWaitForVersion(
      reopenedPage,
      "做一个极简计数器应用，点击按钮递增数字。",
      "v2"
    );
    await waitForPreviewReady(reopenedPage);
    await expect(
      reopenedFrame.getByRole("heading", { name: "独立计数器项目" })
    ).toBeVisible({ timeout: 30_000 });

    // Switch back to Project 1
    await reopenedPage.getByTestId(`project-item-${project1Id}`).click();
    await expect(reopenedPage.getByTestId("save-status-badge")).toContainText(
      "代码已保存 · v4",
      { timeout: 30_000 }
    );
    await waitForPreviewReady(reopenedPage);
    await expect(reopenedFrame.locator('[data-theme="dark"]')).toBeVisible({
      timeout: 30_000,
    });
    await maybeCapture(reopenedPage, "03-reloaded-restored-session.png");
    await expect(reopenedFrame.getByRole("heading", { name: "个人读书清单" })).toBeVisible();

    // ---------------------------------------------------------
    // Criterion 5: Restore old version v2 -> preview shows v2, history preserved, continue modifying -> v6
    // ---------------------------------------------------------
    await reopenedPage.getByTestId("tab-versions").click();
    await expect(reopenedPage.getByTestId("version-item-v4")).toBeVisible();
    await expect(reopenedPage.getByTestId("version-item-v2")).toBeVisible();

    await reopenedPage.getByTestId("restore-version-v2").click();
    await expect(reopenedPage.getByTestId("save-status-badge")).toContainText(
      "代码已保存 · v5",
      { timeout: 30_000 }
    );
    await waitForPreviewReady(reopenedPage);
    // v2 was light theme without author field
    await expect(reopenedFrame.locator('[data-theme="light"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(reopenedFrame.getByLabel("作者")).toHaveCount(0);

    // Check history still has v1..v5
    await reopenedPage.getByTestId("tab-versions").click();
    await expect(reopenedPage.getByTestId("version-item-v5")).toBeVisible();
    await expect(reopenedPage.getByTestId("version-item-v4")).toBeVisible();
    await expect(reopenedPage.getByTestId("version-item-v2")).toBeVisible();
    await maybeCapture(reopenedPage, "04-version-history-and-rollback.png");
    await reopenedPage.getByTestId("tab-preview").click();

    // Continue modifying on top of restored v5 -> v6
    await sendPromptAndWaitForVersion(
      reopenedPage,
      "在恢复后的版本上补充标题说明",
      "v6"
    );
    await waitForPreviewReady(reopenedPage);
    await expect(
      reopenedFrame.getByRole("heading", { name: "个人读书清单（已继续迭代）" })
    ).toBeVisible({ timeout: 30_000 });

    // ---------------------------------------------------------
    // Criterion 6: Compile/runtime error clearly visible -> click "修复错误" -> new fixed version v8
    // ---------------------------------------------------------
    await sendPromptAndWaitForVersion(
      reopenedPage,
      "[TRIGGER_BROKEN_PREVIEW] 生成一个会触发预览报错的版本",
      "v7"
    );
    await expect(reopenedPage.getByTestId("preview-error-banner")).toBeVisible({
      timeout: 45_000,
    });
    await expect(reopenedPage.getByTestId("preview-status-badge")).toContainText(
      "预览编译失败"
    );
    await maybeCapture(reopenedPage, "05-compile-error-detected.png");

    await reopenedPage.getByTestId("repair-error-btn").click();
    await expect(reopenedPage.getByTestId("save-status-badge")).toContainText(
      "代码已保存 · v8",
      { timeout: 45_000 }
    );
    await waitForPreviewReady(reopenedPage);
    await expect(reopenedPage.getByTestId("preview-error-banner")).toHaveCount(0);
    await expect(reopenedFrame.getByRole("heading", { name: "个人读书清单" })).toBeVisible();

    // ---------------------------------------------------------
    // Criterion 7: Model failure & duplicate requestId preserve previously committed v8
    // ---------------------------------------------------------
    await reopenedPage
      .getByTestId("chat-input")
      .fill("[TRIGGER_RATE_LIMIT] 模拟模型限流失败");
    await reopenedPage.getByTestId("chat-send-btn").click();
    await expect(reopenedPage.getByTestId("chat-error-banner")).toBeVisible({
      timeout: 30_000,
    });
    await expect(reopenedPage.getByTestId("retry-generation-btn")).toBeVisible();

    // Verify v8 is still current version and intact via API
    const detailAfterFail = await reopenedPage.evaluate(async (pid) => {
      const r = await fetch(`/api/projects/${pid}`);
      return r.json();
    }, project1Id);
    expect(detailAfterFail.currentVersion.version_number).toBe(8);

    // Duplicate requestId submission via API produces at most one version
    const dupReqId = `e2e-dup-${Date.now()}`;
    const firstSubmitStatus = await reopenedPage.evaluate(
      async ({ pid, vid, rid }) => {
        const r = await fetch(`/api/projects/${pid}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: rid,
            baseVersionId: vid,
            message: "增加作者字段",
          }),
        });
        // Consume full SSE stream
        await r.text();
        return r.status;
      },
      {
        pid: project1Id!,
        vid: detailAfterFail.currentVersion.id,
        rid: dupReqId,
      }
    );
    expect(firstSubmitStatus).toBe(200);

    const dupSubmitRes = await reopenedPage.evaluate(
      async ({ pid, vid, rid }) => {
        const r = await fetch(`/api/projects/${pid}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: rid,
            baseVersionId: vid,
            message: "增加作者字段",
          }),
        });
        return { status: r.status, body: await r.json() };
      },
      {
        pid: project1Id!,
        vid: detailAfterFail.currentVersion.id,
        rid: dupReqId,
      }
    );
    expect(dupSubmitRes.status).toBe(409);
    expect(dupSubmitRes.body.outcome).toBe("duplicate");

    const detailAfterDup = await reopenedPage.evaluate(async (pid) => {
      const r = await fetch(`/api/projects/${pid}`);
      return r.json();
    }, project1Id);
    expect(detailAfterDup.currentVersion.version_number).toBe(9);

    // ---------------------------------------------------------
    // Criterion 8: Independent visitor B cannot read or mutate Visitor A's project
    // ---------------------------------------------------------
    const visitorBContext = await browser.newContext();
    const visitorBPage = await visitorBContext.newPage();
    await visitorBPage.goto("/");
    await expect(visitorBPage.getByTestId("example-prompts")).toBeVisible({
      timeout: 30_000,
    });
    await expect(visitorBPage.getByTestId("chat-input")).toBeEnabled({
      timeout: 30_000,
    });

    // Visitor B project list must NOT contain Visitor A's project
    await expect(visitorBPage.getByTestId(`project-item-${project1Id}`)).toHaveCount(0);

    // Visitor B API attempts against Visitor A's project must return 404
    const bReadStatus = await visitorBPage.evaluate(async (pid) => {
      const r = await fetch(`/api/projects/${pid}`);
      return r.status;
    }, project1Id);
    expect(bReadStatus).toBe(404);

    const bRestoreStatus = await visitorBPage.evaluate(
      async ({ pid, vid }) => {
        const r = await fetch(`/api/projects/${pid}/restore`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetVersionId: vid }),
        });
        return r.status;
      },
      { pid: project1Id!, vid: detailAfterDup.currentVersion.id }
    );
    expect(bRestoreStatus).toBe(404);

    await visitorBContext.close();
    await reopenedContext.close();
  });
});
