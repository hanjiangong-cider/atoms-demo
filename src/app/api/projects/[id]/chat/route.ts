import { NextResponse } from "next/server";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  type ModelMessage,
} from "ai";
import { z } from "zod";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import {
  commitGenerationVersionRpc,
  finishGenerationRunRpc,
  getProjectDetail,
  getUserQuota,
  startGenerationRunRpc,
} from "@/lib/db/projects";
import {
  MAX_AGENT_STEPS,
  RUN_TIMEOUT_MS,
  createConfiguredLanguageModel,
  getModelRuntimeConfig,
} from "@/lib/agent/config";
import { createAgentToolsAndState } from "@/lib/agent/run-agent";
import { classifyAgentError, logSafeServerEvent } from "@/lib/agent/errors";
import type { MessageRecord, ProjectFiles, RunStatus } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 180;

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const chatRequestSchema = z.object({
  requestId: z.string().trim().min(1).max(128),
  baseVersionId: z.string().uuid().nullable().optional(),
  message: z.string().trim().max(8000).optional(),
  messages: z
    .array(
      z.object({
        role: z.string(),
        content: z.string().optional(),
        parts: z.array(z.any()).optional(),
      })
    )
    .optional(),
  mode: z.enum(["generate", "repair"]).optional(),
  compileError: z.string().max(4000).optional(),
});

function extractUserPrompt(data: z.infer<typeof chatRequestSchema>): string {
  if (data.message && data.message.trim().length > 0) {
    return data.message.trim();
  }
  if (Array.isArray(data.messages)) {
    for (let i = data.messages.length - 1; i >= 0; i -= 1) {
      const m = data.messages[i];
      if (m.role !== "user") continue;
      if (typeof m.content === "string" && m.content.trim().length > 0) {
        return m.content.trim();
      }
      if (Array.isArray(m.parts)) {
        const text = m.parts
          .filter((p) => p && p.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n")
          .trim();
        if (text.length > 0) return text;
      }
    }
  }
  return "";
}

function buildConversationModelMessages(
  history: MessageRecord[],
  currentUserPrompt: string,
  compileError?: string
): ModelMessage[] {
  const recent = history
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-12);

  const modelMessages: ModelMessage[] = recent.map((m) => ({
    role: m.role === "user" ? "user" : "assistant",
    content: m.content || "",
  }));

  const finalPrompt = compileError
    ? `${currentUserPrompt}\n\n【Sandpack 编译/运行错误详情】\n${compileError}\n\n请先调用 read_project 查看当前代码，定位并修复以上错误，再调用 write_files 和 save_version 保存修复后的新版本。`
    : currentUserPrompt;

  modelMessages.push({
    role: "user",
    content: finalPrompt,
  });

  return modelMessages;
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = Date.now();
  try {
    const { supabase, user } = await getAuthenticatedSupabase(request);
    if (!user) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "请先建立访客会话。" },
        { status: 401 }
      );
    }

    const { id: projectId } = await context.params;
    if (!UUID_REGEX.test(projectId)) {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    const rawBody = await request.json().catch(() => null);
    const parsed = chatRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        {
          code: "INVALID_PAYLOAD",
          message: "请求参数不完整，必须包含 requestId 与消息内容。",
        },
        { status: 400 }
      );
    }

    const userPrompt = extractUserPrompt(parsed.data);
    if (!userPrompt) {
      return NextResponse.json(
        { code: "EMPTY_MESSAGE", message: "请输入应用需求或修复说明。" },
        { status: 400 }
      );
    }

    // Load project detail (also enforces RLS ownership check and reclaims stale runs)
    const detail = await getProjectDetail(supabase, projectId, user.id);
    if (!detail || !detail.currentVersion) {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    // Check duplicate requestId early before checking model config so idempotent retries always get consistent result
    const { data: existingDup } = await supabase
      .from("runs")
      .select("*")
      .eq("project_id", projectId)
      .eq("request_id", parsed.data.requestId)
      .maybeSingle();

    if (existingDup) {
      return NextResponse.json(
        {
          code: "DUPLICATE_REQUEST",
          outcome: "duplicate",
          run: existingDup,
          currentVersionId: detail.project.current_version_id,
          message: "该请求已提交过，已返回已有任务状态，不会重复创建版本。",
        },
        { status: 409 }
      );
    }

    // Verify model configuration exists (no silent mock fallback)
    if (!getModelRuntimeConfig()) {
      const classified = classifyAgentError({ code: "MODEL_NOT_CONFIGURED" });
      return NextResponse.json(
        {
          code: classified.code,
          message: classified.message,
          retryable: classified.retryable,
        },
        { status: 503 }
      );
    }

    const baseVersionId = parsed.data.baseVersionId ?? detail.project.current_version_id;
    const displayContent = parsed.data.compileError
      ? `${userPrompt}\n\n[编译错误]\n${parsed.data.compileError.slice(0, 600)}`
      : userPrompt;

    const startRes = await startGenerationRunRpc(supabase, {
      projectId,
      requestId: parsed.data.requestId,
      baseVersionId,
      userContent: displayContent,
      userParts: [{ type: "text", text: displayContent }],
    });

    if (startRes.outcome === "not_found") {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    if (startRes.outcome === "duplicate") {
      return NextResponse.json(
        {
          code: "DUPLICATE_REQUEST",
          outcome: "duplicate",
          run: startRes.run,
          currentVersionId: startRes.current_version_id,
          message: "该请求已提交过，已返回已有任务状态，不会重复创建版本。",
        },
        { status: 409 }
      );
    }

    if (startRes.outcome === "busy") {
      return NextResponse.json(
        {
          code: "PROJECT_BUSY",
          outcome: "busy",
          activeRun: startRes.active_run,
          currentVersionId: startRes.current_version_id,
          message: "当前项目已有正在运行的生成任务，请等待完成后再发送。",
        },
        { status: 409 }
      );
    }

    if (startRes.outcome === "version_conflict") {
      return NextResponse.json(
        {
          code: "VERSION_CONFLICT",
          outcome: "version_conflict",
          currentVersionId: startRes.current_version_id,
          message: "项目当前版本已变更，请刷新到最新代码后再提交。",
        },
        { status: 409 }
      );
    }

    if (startRes.outcome === "quota_exceeded") {
      return NextResponse.json(
        {
          code: "DAILY_QUOTA_EXCEEDED",
          outcome: "quota_exceeded",
          usedToday: startRes.used_today,
          dailyLimit: startRes.daily_limit,
          message: `今日生成次数已达上限（${startRes.used_today}/${startRes.daily_limit}），请明天再试。`,
        },
        { status: 429 }
      );
    }

    const run = startRes.run;
    const quota = {
      usedToday: startRes.used_today,
      dailyLimit: startRes.daily_limit,
      remaining: Math.max(0, startRes.daily_limit - startRes.used_today),
    };
    const baseVersion = detail.currentVersion;
    const modelMessages = buildConversationModelMessages(
      detail.messages,
      userPrompt,
      parsed.data.compileError
    );

    logSafeServerEvent("info", "generation_run_started", {
      projectId,
      runId: run.id,
      baseVersionId: baseVersion.id,
      usedToday: quota.usedToday,
    });

    const model = createConfiguredLanguageModel();

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        writer.write({
          type: "data-run-status",
          data: {
            runId: run.id,
            status: "running",
            quota,
          },
        });

        const { result, state, cleanup } = createAgentToolsAndState({
          projectId,
          projectName: detail.project.name,
          runId: run.id,
          baseVersion,
          model,
          messages: modelMessages,
          maxSteps: MAX_AGENT_STEPS,
          timeoutMs: RUN_TIMEOUT_MS,
          onSaveVersion: async (files: ProjectFiles, summary: string) => {
            try {
              const commitRes = await commitGenerationVersionRpc(supabase, {
                projectId,
                runId: run.id,
                files,
                summary,
              });
              if (commitRes.outcome === "saved" || commitRes.outcome === "already_saved") {
                return {
                  ok: true,
                  alreadySaved: commitRes.outcome === "already_saved",
                  version: commitRes.version,
                };
              }
              return {
                ok: false,
                error: `版本提交未成功（${commitRes.outcome}），当前仍保留上一版本。`,
              };
            } catch (saveErr) {
              logSafeServerEvent("error", "commit_version_failed", {
                projectId,
                runId: run.id,
                reason: saveErr instanceof Error ? saveErr.message : "unknown",
              });
              return {
                ok: false,
                error: "数据库保存版本失败，当前仍保留上一版本。",
              };
            }
          },
          onVersionCommitted: (version) => {
            writer.write({
              type: "data-version-saved",
              data: {
                runId: run.id,
                status: "running",
                savedVersionId: version.id,
                versionNumber: version.version_number,
                versionSummary: version.summary,
                files: version.files,
              },
            });
          },
        });

        let streamError: unknown = null;

        try {
          writer.merge(
            result.toUIMessageStream({
              sendFinish: false,
              onError: (err) => {
                streamError = err;
                return classifyAgentError(err).message;
              },
            })
          );

          const [steps, finalText, totalUsage] = await Promise.all([
            result.steps,
            result.text,
            result.totalUsage,
          ]);

          cleanup();

          const persistedParts: unknown[] = [];
          for (const step of steps) {
            for (const tc of step.toolCalls ?? []) {
              const matchingResult = (step.toolResults ?? []).find(
                (tr) => tr.toolCallId === tc.toolCallId
              );
              persistedParts.push({
                type: `tool-${tc.toolName}`,
                toolCallId: tc.toolCallId,
                toolName: tc.toolName,
                state: matchingResult ? "output-available" : "input-available",
                input: tc.input,
                output: matchingResult?.output,
              });
            }
            if (step.text && step.text.trim().length > 0) {
              persistedParts.push({
                type: "text",
                text: step.text,
              });
            }
          }

          let finalStatus: Exclude<RunStatus, "running">;
          let errorCode: string | null = null;
          let errorMessage: string | null = null;

          if (state.savedVersion) {
            finalStatus = "completed";
          } else if (state.saveError) {
            finalStatus = "failed";
            errorCode = "SAVE_VERSION_FAILED";
            errorMessage = state.saveError;
          } else if (steps.length >= MAX_AGENT_STEPS) {
            finalStatus = "incomplete";
            errorCode = "STEP_LIMIT_INCOMPLETE";
            errorMessage = `本轮已达到 ${MAX_AGENT_STEPS} 步上限但尚未完成版本保存，已保留上一版本，你可以点击重试。`;
          } else {
            finalStatus = "incomplete";
            errorCode = "NO_VERSION_SAVED";
            errorMessage =
              "模型未提交新版本，当前项目保持上一已提交版本。你可以补充需求或重试。";
          }

          const durationMs = Date.now() - startedAt;
          const summaryText =
            finalText?.trim() ||
            (state.savedVersion
              ? `已完成修改并保存为 v${state.savedVersion.version_number}：${state.savedVersion.summary}`
              : errorMessage ?? "");

          if (persistedParts.length === 0 && summaryText) {
            persistedParts.push({ type: "text", text: summaryText });
          }

          await finishGenerationRunRpc(supabase, {
            projectId,
            runId: run.id,
            status: finalStatus,
            assistantContent: summaryText,
            assistantParts: persistedParts,
            errorCode,
            errorMessage,
            durationMs,
            usage: totalUsage ? (totalUsage as unknown as Record<string, unknown>) : null,
          });

          const updatedQuota = await getUserQuota(supabase, user.id);

          writer.write({
            type: "data-run-finished",
            data: {
              runId: run.id,
              status: finalStatus,
              savedVersionId: state.savedVersion?.id ?? null,
              versionNumber: state.savedVersion?.version_number ?? null,
              versionSummary: state.savedVersion?.summary ?? null,
              files: state.savedVersion?.files ?? null,
              errorCode,
              errorMessage,
              quota: updatedQuota,
            },
          });

          logSafeServerEvent("info", "generation_run_finished", {
            projectId,
            runId: run.id,
            status: finalStatus,
            steps: steps.length,
            savedVersionId: state.savedVersion?.id ?? null,
            durationMs,
          });
        } catch (err) {
          cleanup();
          const actualErr = streamError ?? err;
          const classified = classifyAgentError(actualErr);
          const durationMs = Date.now() - startedAt;

          // If a version was already committed before a post-commit summary failure, preserve it!
          if (state.savedVersion) {
            const fallbackSummary = `版本 v${state.savedVersion.version_number} 已成功提交（${state.savedVersion.summary}），但摘要流式输出中断。`;
            await finishGenerationRunRpc(supabase, {
              projectId,
              runId: run.id,
              status: "completed",
              assistantContent: fallbackSummary,
              assistantParts: [{ type: "text", text: fallbackSummary }],
              errorCode: null,
              errorMessage: null,
              durationMs,
            });

            writer.write({
              type: "data-run-finished",
              data: {
                runId: run.id,
                status: "completed",
                savedVersionId: state.savedVersion.id,
                versionNumber: state.savedVersion.version_number,
                versionSummary: state.savedVersion.summary,
                files: state.savedVersion.files,
                errorCode: null,
                errorMessage: null,
              },
            });

            logSafeServerEvent("warn", "generation_summary_failed_after_commit", {
              projectId,
              runId: run.id,
              savedVersionId: state.savedVersion.id,
              errorCode: classified.code,
            });
            return;
          }

          const finalStatus: Exclude<RunStatus, "running"> =
            classified.code === "RUN_TIMEOUT" ? "interrupted" : "failed";

          await finishGenerationRunRpc(supabase, {
            projectId,
            runId: run.id,
            status: finalStatus,
            assistantContent: classified.message,
            assistantParts: [{ type: "text", text: classified.message }],
            errorCode: classified.code,
            errorMessage: classified.message,
            durationMs,
          });

          writer.write({
            type: "data-run-finished",
            data: {
              runId: run.id,
              status: finalStatus,
              savedVersionId: null,
              versionNumber: null,
              errorCode: classified.code,
              errorMessage: classified.message,
            },
          });

          logSafeServerEvent("error", "generation_run_failed", {
            projectId,
            runId: run.id,
            status: finalStatus,
            errorCode: classified.code,
            durationMs,
          });
        }
      },
      onError: (err) => classifyAgentError(err).message,
    });

    return createUIMessageStreamResponse({ stream });
  } catch (err) {
    const classified = classifyAgentError(err);
    return NextResponse.json(
      {
        code: classified.code,
        message: classified.message,
        retryable: classified.retryable,
      },
      { status: classified.httpStatus ?? 500 }
    );
  }
}
