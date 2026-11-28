import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  MessageRecord,
  ProjectDetailResponse,
  ProjectFiles,
  ProjectListItem,
  ProjectRecord,
  QuotaStatus,
  RunRecord,
  RunStatus,
  VersionRecord,
  VersionSummary,
} from "@/lib/types";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";

export const DAILY_GENERATION_LIMIT = 20;
export const STALE_RUN_SECONDS = 135;

export async function getUserQuota(
  supabase: SupabaseClient,
  userId: string
): Promise<QuotaStatus> {
  const today = new Date().toISOString().slice(0, 10);
  const { data } = await supabase
    .from("daily_generation_usage")
    .select("count")
    .eq("user_id", userId)
    .eq("usage_date", today)
    .maybeSingle();

  const usedToday = typeof data?.count === "number" ? data.count : 0;
  return {
    usedToday,
    dailyLimit: DAILY_GENERATION_LIMIT,
    remaining: Math.max(0, DAILY_GENERATION_LIMIT - usedToday),
  };
}

export async function listProjectsForUser(
  supabase: SupabaseClient
): Promise<ProjectListItem[]> {
  const { data: projects, error } = await supabase
    .from("projects")
    .select("*")
    .order("updated_at", { ascending: false });

  if (error) {
    throw new Error(`读取项目列表失败：${error.message}`);
  }

  if (!projects || projects.length === 0) {
    return [];
  }

  const projectIds = projects.map((p) => p.id);
  const { data: versions } = await supabase
    .from("versions")
    .select("project_id, version_number, summary")
    .in("project_id", projectIds)
    .order("version_number", { ascending: false });

  const stats = new Map<string, { count: number; latestSummary: string | null }>();
  for (const v of versions ?? []) {
    const existing = stats.get(v.project_id);
    if (!existing) {
      stats.set(v.project_id, {
        count: 1,
        latestSummary: v.summary || null,
      });
    } else {
      existing.count += 1;
    }
  }

  return (projects as ProjectRecord[]).map((p) => {
    const st = stats.get(p.id);
    return {
      ...p,
      version_count: st?.count ?? 0,
      latest_summary: st?.latestSummary ?? null,
    };
  });
}

export async function createProjectWithInitialVersion(
  supabase: SupabaseClient,
  name: string,
  initialFiles: ProjectFiles = INITIAL_EDITABLE_FILES
): Promise<{ project: ProjectRecord; version: VersionRecord }> {
  const { data, error } = await supabase.rpc("create_project_with_initial_version", {
    p_name: name,
    p_initial_files: initialFiles,
    p_summary: "初始模板",
  });

  if (error || !data) {
    throw new Error(`创建项目失败：${error?.message ?? "数据库未返回结果"}`);
  }

  const parsed = data as { project: ProjectRecord; version: VersionRecord };
  return parsed;
}

export async function getProjectDetail(
  supabase: SupabaseClient,
  projectId: string,
  userId: string
): Promise<ProjectDetailResponse | null> {
  const readRuns = () => supabase
    .from("runs")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(10);

  // All detail reads use the authenticated client and are scoped by RLS.
  const [projectRes, versionsRes, messagesRes, initialRuns, quota] = await Promise.all([
    supabase
      .from("projects")
      .select("*, current_version:versions!projects_current_version_id_fkey(*)")
      .eq("id", projectId)
      .eq("user_id", userId)
      .maybeSingle(),
    supabase
      .from("versions")
      .select(
        "id, project_id, version_number, summary, parent_version_id, restored_from_version_id, run_id, created_at"
      )
      .eq("project_id", projectId)
      .order("version_number", { ascending: false }),
    supabase
      .from("messages")
      .select("*")
      .eq("project_id", projectId)
      .order("created_at", { ascending: true }),
    readRuns(),
    getUserQuota(supabase, userId),
  ]);

  if (projectRes.error) throw new Error("读取项目失败");
  if (!projectRes.data) return null;
  if (versionsRes.error || messagesRes.error || initialRuns.error) {
    throw new Error("读取项目详情失败");
  }

  const { current_version: currentVersion, ...project } = projectRes.data;
  let runs = initialRuns.data as RunRecord[];

  // The RPC locks the project row. Only call it for a running task past its deadline.
  if (runs.some((run) =>
    run.status === "running" &&
    Date.parse(run.started_at) < Date.now() - STALE_RUN_SECONDS * 1_000
  )) {
    const { error } = await supabase.rpc("reclaim_stale_project_runs", {
      p_project_id: projectId,
      p_stale_seconds: STALE_RUN_SECONDS,
    });
    if (error) throw new Error("恢复项目任务状态失败");
    const refreshed = await readRuns();
    if (refreshed.error) throw new Error("读取项目任务状态失败");
    runs = refreshed.data as RunRecord[];
  }
  const activeRun = runs.find((r) => r.status === "running") ?? null;
  const latestRun = runs[0] ?? null;

  return {
    project: project as ProjectRecord,
    currentVersion: currentVersion?.project_id === projectId ? currentVersion as VersionRecord : null,
    versions: (versionsRes.data ?? []) as VersionSummary[],
    messages: (messagesRes.data ?? []) as MessageRecord[],
    latestRun,
    activeRun,
    quota,
  };
}

export async function getProjectVersion(
  supabase: SupabaseClient,
  projectId: string,
  versionId: string
): Promise<VersionRecord | null> {
  const { data, error } = await supabase
    .from("versions")
    .select("*")
    .eq("project_id", projectId)
    .eq("id", versionId)
    .maybeSingle();

  if (error) {
    throw new Error(`读取版本快照失败：${error.message}`);
  }
  return (data as VersionRecord | null) ?? null;
}

export type StartRunRpcResult =
  | { outcome: "not_found" }
  | { outcome: "duplicate"; run: RunRecord; current_version_id: string | null }
  | { outcome: "busy"; active_run: RunRecord; current_version_id: string | null }
  | { outcome: "version_conflict"; current_version_id: string | null }
  | { outcome: "quota_exceeded"; used_today: number; daily_limit: number }
  | {
      outcome: "started";
      run: RunRecord;
      user_message: MessageRecord;
      used_today: number;
      daily_limit: number;
    };

export async function startGenerationRunRpc(
  supabase: SupabaseClient,
  params: {
    projectId: string;
    requestId: string;
    baseVersionId: string | null;
    userContent: string;
    userParts?: unknown[];
    dailyLimit?: number;
  }
): Promise<StartRunRpcResult> {
  const { data, error } = await supabase.rpc("start_generation_run", {
    p_project_id: params.projectId,
    p_request_id: params.requestId,
    p_base_version_id: params.baseVersionId,
    p_user_content: params.userContent,
    p_user_parts: params.userParts ?? [{ type: "text", text: params.userContent }],
    p_daily_limit: params.dailyLimit ?? DAILY_GENERATION_LIMIT,
    p_stale_seconds: STALE_RUN_SECONDS,
  });

  if (error || !data) {
    throw new Error(`启动生成任务失败：${error?.message ?? "数据库未返回结果"}`);
  }

  return data as StartRunRpcResult;
}

export type CommitVersionRpcResult =
  | { outcome: "not_found" }
  | { outcome: "run_not_found" }
  | { outcome: "run_not_running"; status: RunStatus }
  | { outcome: "version_conflict"; current_version_id: string | null }
  | { outcome: "already_saved"; version: VersionRecord }
  | { outcome: "saved"; version: VersionRecord };

export async function commitGenerationVersionRpc(
  supabase: SupabaseClient,
  params: {
    projectId: string;
    runId: string;
    files: ProjectFiles;
    summary: string;
  }
): Promise<CommitVersionRpcResult> {
  const { data, error } = await supabase.rpc("commit_generation_version", {
    p_project_id: params.projectId,
    p_run_id: params.runId,
    p_files: params.files,
    p_summary: params.summary,
  });

  if (error || !data) {
    throw new Error(`保存版本失败：${error?.message ?? "数据库未返回结果"}`);
  }

  return data as CommitVersionRpcResult;
}

export async function finishGenerationRunRpc(
  supabase: SupabaseClient,
  params: {
    projectId: string;
    runId: string;
    status: Exclude<RunStatus, "running">;
    assistantContent?: string;
    assistantParts?: unknown[];
    errorCode?: string | null;
    errorMessage?: string | null;
    durationMs?: number | null;
    usage?: Record<string, unknown> | null;
  }
): Promise<{ outcome: string; run?: RunRecord }> {
  const { data, error } = await supabase.rpc("finish_generation_run", {
    p_project_id: params.projectId,
    p_run_id: params.runId,
    p_status: params.status,
    p_assistant_content: params.assistantContent ?? "",
    p_assistant_parts: params.assistantParts ?? [],
    p_error_code: params.errorCode ?? null,
    p_error_message: params.errorMessage ?? null,
    p_duration_ms: params.durationMs ?? null,
    p_usage: params.usage ?? null,
  });

  if (error || !data) {
    throw new Error(`更新任务终态失败：${error?.message ?? "数据库未返回结果"}`);
  }

  return data as { outcome: string; run?: RunRecord };
}

export type RestoreVersionRpcResult =
  | { outcome: "not_found" }
  | { outcome: "busy" }
  | { outcome: "version_not_found" }
  | { outcome: "restored"; project: ProjectRecord; version: VersionRecord };

export async function restoreProjectVersionRpc(
  supabase: SupabaseClient,
  projectId: string,
  targetVersionId: string
): Promise<RestoreVersionRpcResult> {
  const { data, error } = await supabase.rpc("restore_project_version", {
    p_project_id: projectId,
    p_target_version_id: targetVersionId,
    p_stale_seconds: STALE_RUN_SECONDS,
  });

  if (error || !data) {
    throw new Error(`恢复版本失败：${error?.message ?? "数据库未返回结果"}`);
  }

  return data as RestoreVersionRpcResult;
}
