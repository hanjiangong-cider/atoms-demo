import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  commitGenerationVersionRpc,
  createProjectWithInitialVersion,
  finishGenerationRunRpc,
  getProjectDetail,
  restoreProjectVersionRpc,
  startGenerationRunRpc,
} from "@/lib/db/projects";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";

function loadLocalEnv(): Record<string, string> {
  const envPath = path.join(process.cwd(), ".env.local");
  const out: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    out[k] = v;
  }
  return out;
}

const localEnv = loadLocalEnv();
const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  localEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

async function resilientFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        return await fetch(input, {
          ...init,
          signal: init?.signal ?? controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function createAnonymousVisitor(): Promise<{
  client: SupabaseClient;
  userId: string;
}> {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }
  const client = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      fetch: resilientFetch,
    },
  });
  const { data, error } = await client.auth.signInAnonymously();
  if (error || !data.user) {
    throw new Error(`Anonymous sign-in failed: ${error?.message}`);
  }
  return { client, userId: data.user.id };
}

describe("Supabase Postgres + RLS + Transactional RPC integration", () => {
  it("enforces transactional save, idempotency, single active run, version conflict, restore, failure preservation, daily quota, and visitor RLS isolation", async () => {
    const visitorA = await createAnonymousVisitor();
    const visitorB = await createAnonymousVisitor();
    expect(visitorA.userId).not.toBe(visitorB.userId);

    // 1. Visitor A creates project -> v1 created atomically
    const created = await createProjectWithInitialVersion(
      visitorA.client,
      "集成测试读书清单",
      INITIAL_EDITABLE_FILES
    );
    const projectId = created.project.id;
    const v1 = created.version;
    expect(v1.version_number).toBe(1);
    expect(created.project.current_version_id).toBe(v1.id);

    // 2. RLS & direct write isolation check: Visitor B cannot read or mutate Visitor A's project
    const bDetail = await getProjectDetail(visitorB.client, projectId, visitorB.userId);
    expect(bDetail).toBeNull();

    const { data: bVersions } = await visitorB.client
      .from("versions")
      .select("*")
      .eq("project_id", projectId);
    expect(bVersions).toEqual([]);

    const bStartAttempt = await startGenerationRunRpc(visitorB.client, {
      projectId,
      requestId: `b-hack-${Date.now()}`,
      baseVersionId: v1.id,
      userContent: "非法修改他人项目",
    });
    expect(bStartAttempt.outcome).toBe("not_found");

    const bRestoreAttempt = await restoreProjectVersionRpc(
      visitorB.client,
      projectId,
      v1.id
    );
    expect(bRestoreAttempt.outcome).toBe("not_found");

    // Client direct INSERT into versions/runs must be rejected (no client write privileges)
    const { error: directWriteErr } = await visitorA.client.from("versions").insert({
      project_id: projectId,
      version_number: 99,
      files: INITIAL_EDITABLE_FILES,
      summary: "forged",
    });
    expect(directWriteErr).not.toBeNull();

    // 3. Start generation run 1
    const req1 = `req-1-${Date.now()}`;
    const start1 = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: req1,
      baseVersionId: v1.id,
      userContent: "生成读书清单",
    });
    expect(start1.outcome).toBe("started");
    if (start1.outcome !== "started") throw new Error("expected started");
    expect(start1.used_today).toBe(1);

    // 4. Duplicate requestId returns duplicate without creating a second run or consuming quota
    const dup1 = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: req1,
      baseVersionId: v1.id,
      userContent: "生成读书清单",
    });
    expect(dup1.outcome).toBe("duplicate");
    if (dup1.outcome === "duplicate") {
      expect(dup1.run.id).toBe(start1.run.id);
    }

    // 5. Concurrent second run on same project is rejected as busy, and restore is also blocked while running
    const busyAttempt = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: `req-busy-${Date.now()}`,
      baseVersionId: v1.id,
      userContent: "并发提交",
    });
    expect(busyAttempt.outcome).toBe("busy");

    const busyRestore = await restoreProjectVersionRpc(visitorA.client, projectId, v1.id);
    expect(busyRestore.outcome).toBe("busy");

    // 6. Commit v2 inside transaction; repeating commit on same run returns already_saved (at-most-once)
    const v2Files = {
      ...INITIAL_EDITABLE_FILES,
      "/App.tsx": `export default function App() { return <h1>读书清单 v2</h1>; }`,
    };
    const commit1 = await commitGenerationVersionRpc(visitorA.client, {
      projectId,
      runId: start1.run.id,
      files: v2Files,
      summary: "创建读书清单",
    });
    expect(commit1.outcome).toBe("saved");
    if (commit1.outcome !== "saved") throw new Error("expected saved");
    const v2 = commit1.version;
    expect(v2.version_number).toBe(2);
    expect(v2.parent_version_id).toBe(v1.id);

    const commitRepeat = await commitGenerationVersionRpc(visitorA.client, {
      projectId,
      runId: start1.run.id,
      files: v2Files,
      summary: "重复提交",
    });
    expect(commitRepeat.outcome).toBe("already_saved");
    if (commitRepeat.outcome === "already_saved") {
      expect(commitRepeat.version.id).toBe(v2.id);
    }

    await finishGenerationRunRpc(visitorA.client, {
      projectId,
      runId: start1.run.id,
      status: "completed",
      assistantContent: "已完成 v2",
    });

    // 7. Base version conflict check: sending stale baseVersionId = v1.id returns version_conflict
    const conflictRes = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: `req-conflict-${Date.now()}`,
      baseVersionId: v1.id,
      userContent: "基于过期版本提交",
    });
    expect(conflictRes.outcome).toBe("version_conflict");
    if (conflictRes.outcome === "version_conflict") {
      expect(conflictRes.current_version_id).toBe(v2.id);
    }

    // 8. Failed run preserves previously committed v2 intact
    const startFail = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: `req-fail-${Date.now()}`,
      baseVersionId: v2.id,
      userContent: "会失败的请求",
    });
    expect(startFail.outcome).toBe("started");
    if (startFail.outcome !== "started") throw new Error("expected started");

    await finishGenerationRunRpc(visitorA.client, {
      projectId,
      runId: startFail.run.id,
      status: "failed",
      assistantContent: "模型服务异常",
      errorCode: "MODEL_EXECUTION_ERROR",
      errorMessage: "模型服务异常",
    });

    const detailAfterFail = await getProjectDetail(
      visitorA.client,
      projectId,
      visitorA.userId
    );
    expect(detailAfterFail?.currentVersion?.id).toBe(v2.id);
    expect(detailAfterFail?.currentVersion?.files["/App.tsx"]).toContain("读书清单 v2");

    // 9. Restore v1 creates immutable v3 with restored_from_version_id = v1.id and preserves v1 & v2
    const restored = await restoreProjectVersionRpc(visitorA.client, projectId, v1.id);
    expect(restored.outcome).toBe("restored");
    if (restored.outcome !== "restored") throw new Error("expected restored");
    const v3 = restored.version;
    expect(v3.version_number).toBe(3);
    expect(v3.restored_from_version_id).toBe(v1.id);
    expect(v3.parent_version_id).toBe(v2.id);
    expect(v3.files["/App.tsx"]).toBe(v1.files["/App.tsx"]);

    // 10. Atomic daily quota check (using p_daily_limit = 2, already used 2 today)
    const quotaRes = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: `req-quota-${Date.now()}`,
      baseVersionId: v3.id,
      userContent: "超额测试",
      dailyLimit: 2,
    });
    expect(quotaRes.outcome).toBe("quota_exceeded");
    if (quotaRes.outcome === "quota_exceeded") {
      expect(quotaRes.used_today).toBe(2);
      expect(quotaRes.daily_limit).toBe(2);
    }

    // Can continue modifying from restored v3 -> v4 (with normal daily limit 20)
    const startAfterRestore = await startGenerationRunRpc(visitorA.client, {
      projectId,
      requestId: `req-after-restore-${Date.now()}`,
      baseVersionId: v3.id,
      userContent: "在恢复出的 v3 上继续修改",
    });
    expect(startAfterRestore.outcome).toBe("started");
    if (startAfterRestore.outcome !== "started") throw new Error("expected started");

    const commitV4 = await commitGenerationVersionRpc(visitorA.client, {
      projectId,
      runId: startAfterRestore.run.id,
      files: {
        ...v3.files,
        "/App.tsx": `export default function App() { return <h1>v4 继续修改</h1>; }`,
      },
      summary: "基于 v3 继续迭代",
    });
    expect(commitV4.outcome).toBe("saved");
    if (commitV4.outcome === "saved") {
      expect(commitV4.version.version_number).toBe(4);
      expect(commitV4.version.parent_version_id).toBe(v3.id);
    }
    await finishGenerationRunRpc(visitorA.client, {
      projectId,
      runId: startAfterRestore.run.id,
      status: "completed",
      assistantContent: "已完成 v4",
    });

    const finalDetail = await getProjectDetail(
      visitorA.client,
      projectId,
      visitorA.userId
    );
    expect(finalDetail?.versions.map((v) => v.version_number)).toEqual([4, 3, 2, 1]);
  });
});
