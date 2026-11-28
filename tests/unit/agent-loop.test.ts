import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createAgentToolsAndState } from "@/lib/agent/run-agent";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";
import type { ProjectFiles, VersionRecord } from "@/lib/types";
import { createFixtureModelServer } from "../helpers/fixture-model-server.mjs";

let server: ReturnType<typeof createFixtureModelServer>;
let baseURL = "";

const BASE_VERSION: VersionRecord = {
  id: "00000000-0000-0000-0000-000000000001",
  project_id: "00000000-0000-0000-0000-000000000099",
  version_number: 1,
  files: INITIAL_EDITABLE_FILES,
  summary: "初始模板",
  parent_version_id: null,
  restored_from_version_id: null,
  run_id: null,
  created_at: new Date().toISOString(),
};

beforeAll(async () => {
  server = createFixtureModelServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseURL = `http://127.0.0.1:${addr.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function getTestModel() {
  const provider = createOpenAICompatible({
    name: "fixture-openai-compatible",
    baseURL,
    apiKey: "fixture-key",
  });
  return provider.chatModel("fixture-model");
}

describe("Single Agent streaming tool loop", () => {
  it("runs read_project -> write_files -> save_version -> Chinese summary", async () => {
    let savedFiles: ProjectFiles | null = null;
    let saveCalls = 0;

    const { result, state, cleanup } = createAgentToolsAndState({
      projectId: BASE_VERSION.project_id,
      projectName: "个人读书清单",
      runId: "run-1",
      baseVersion: BASE_VERSION,
      model: getTestModel(),
      messages: [{ role: "user", content: "做一个个人读书清单应用" }],
      onSaveVersion: async (files, summary) => {
        saveCalls += 1;
        savedFiles = files;
        return {
          ok: true,
          version: {
            ...BASE_VERSION,
            id: "00000000-0000-0000-0000-000000000002",
            version_number: 2,
            files,
            summary,
            parent_version_id: BASE_VERSION.id,
          },
        };
      },
    });

    const [steps, finalText] = await Promise.all([result.steps, result.text]);
    cleanup();

    const toolSequence = steps.flatMap((s) =>
      (s.toolCalls ?? []).map((tc) => tc.toolName)
    );
    expect(toolSequence).toEqual(["read_project", "write_files", "save_version"]);
    expect(saveCalls).toBe(1);
    expect(state.savedVersion?.version_number).toBe(2);
    expect(savedFiles?.["/App.tsx"]).toContain("个人读书清单");
    expect(finalText).toContain("读书清单");
  });

  it("feeds write_files validation failure back to Agent so it self-corrects within the same turn", async () => {
    let saveCalls = 0;
    const { result, state, cleanup } = createAgentToolsAndState({
      projectId: BASE_VERSION.project_id,
      projectName: "个人读书清单",
      runId: "run-retry",
      baseVersion: BASE_VERSION,
      model: getTestModel(),
      messages: [
        { role: "user", content: "[TRIGGER_VALIDATION_RETRY] 做一个个人读书清单" },
      ],
      onSaveVersion: async (files, summary) => {
        saveCalls += 1;
        return {
          ok: true,
          version: {
            ...BASE_VERSION,
            id: "00000000-0000-0000-0000-000000000003",
            version_number: 2,
            files,
            summary,
            parent_version_id: BASE_VERSION.id,
          },
        };
      },
    });

    const steps = await result.steps;
    cleanup();

    const toolSequence = steps.flatMap((s) =>
      (s.toolCalls ?? []).map((tc) => tc.toolName)
    );
    expect(toolSequence).toEqual([
      "read_project",
      "write_files",
      "write_files",
      "save_version",
    ]);
    expect(saveCalls).toBe(1);
    expect(state.savedVersion?.version_number).toBe(2);
  });

  it("stops at max 8 steps without overwriting base version when model never saves", async () => {
    let saveCalls = 0;
    const { result, state, cleanup } = createAgentToolsAndState({
      projectId: BASE_VERSION.project_id,
      projectName: "限步测试",
      runId: "run-step-limit",
      baseVersion: BASE_VERSION,
      model: getTestModel(),
      maxSteps: 8,
      messages: [{ role: "user", content: "[TRIGGER_STEP_LIMIT] 测试步数上限" }],
      onSaveVersion: async () => {
        saveCalls += 1;
        return { ok: false, error: "should not be called" };
      },
    });

    const steps = await result.steps;
    cleanup();

    expect(steps.length).toBe(8);
    expect(saveCalls).toBe(0);
    expect(state.savedVersion).toBeNull();
  });

  it("preserves previous version when save_version fails", async () => {
    const { result, state, cleanup } = createAgentToolsAndState({
      projectId: BASE_VERSION.project_id,
      projectName: "保存失败测试",
      runId: "run-save-fail",
      baseVersion: BASE_VERSION,
      model: getTestModel(),
      messages: [{ role: "user", content: "做一个个人读书清单" }],
      onSaveVersion: async () => ({
        ok: false,
        error: "模拟数据库保存失败",
      }),
    });

    await result.steps;
    cleanup();

    expect(state.savedVersion).toBeNull();
    expect(state.saveError).toContain("模拟数据库保存失败");
  });

  it("surfaces model auth failure (401) without modifying base version", async () => {
    const { result, state, cleanup } = createAgentToolsAndState({
      projectId: BASE_VERSION.project_id,
      projectName: "鉴权失败测试",
      runId: "run-auth-fail",
      baseVersion: BASE_VERSION,
      model: getTestModel(),
      messages: [{ role: "user", content: "[TRIGGER_AUTH_ERROR] 测试模型鉴权失败" }],
      onSaveVersion: async () => ({ ok: false, error: "should not save" }),
    });

    await expect(result.steps).rejects.toThrow();
    cleanup();
    expect(state.savedVersion).toBeNull();
  });
});
