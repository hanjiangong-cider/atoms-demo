"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
  AlertCircle,
  Bot,
  Loader2,
  RotateCw,
  Send,
  Sparkles,
  User,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ToolPartCard, extractToolName } from "@/components/workbench/tool-part-card";
import { EXAMPLE_PROMPTS } from "@/lib/template/default-files";
import { cn, generateRequestId } from "@/lib/utils";
import type {
  MessageRecord,
  ProjectFiles,
  QuotaStatus,
  RunRecord,
  RunStreamEventData,
  SaveStatus,
} from "@/lib/types";

interface ChatPanelProps {
  authReady: boolean;
  projectId: string | null;
  projectName: string | null;
  draftRequest: number;
  currentVersionId: string | null;
  persistedMessages: MessageRecord[];
  latestRun: RunRecord | null;
  activeRun: RunRecord | null;
  pendingRepairPrompt: { id: string; error: string } | null;
  onConsumeRepairPrompt: () => void;
  onEnsureProject: (firstPrompt: string) => Promise<{
    projectId: string;
    baseVersionId: string;
  }>;
  onSaveStatusChange: (status: SaveStatus) => void;
  onVersionSaved: (payload: {
    projectId: string;
    versionId: string;
    versionNumber: number;
    summary: string;
    files: ProjectFiles;
  }) => void;
  onRunFinished: (payload: {
    projectId: string;
    status: RunStreamEventData["status"];
    savedVersionId?: string | null;
    quota?: QuotaStatus;
    errorMessage?: string | null;
  }) => void;
  onGeneratingChange: (generating: boolean) => void;
}

function toInitialUiMessages(records: MessageRecord[]): UIMessage[] {
  return records.map((rec) => {
    const rawParts =
      Array.isArray(rec.parts) && rec.parts.length > 0
        ? rec.parts
        : [{ type: "text", text: rec.content || "" }];
    return {
      id: rec.id,
      role: rec.role === "system" ? "assistant" : rec.role,
      parts: rawParts as UIMessage["parts"],
    };
  });
}

function parseErrorText(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { message?: string };
    if (parsed && typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message;
    }
  } catch {
    // Plain text error
  }
  return raw || "请求失败，请稍后重试。";
}

export function ChatPanel({
  authReady,
  projectId,
  projectName,
  draftRequest,
  currentVersionId,
  persistedMessages,
  latestRun,
  activeRun,
  pendingRepairPrompt,
  onConsumeRepairPrompt,
  onEnsureProject,
  onSaveStatusChange,
  onVersionSaved,
  onRunFinished,
  onGeneratingChange,
}: ChatPanelProps) {
  const [inputValue, setInputValue] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastSubmittedPrompt, setLastSubmittedPrompt] = useState<{
    text: string;
    mode: "generate" | "repair";
    compileError?: string;
  } | null>(null);
  const [isCreatingProject, setIsCreatingProject] = useState(false);

  const projectIdRef = useRef<string | null>(projectId);
  projectIdRef.current = projectId;
  const baseVersionIdRef = useRef<string | null>(currentVersionId);
  baseVersionIdRef.current = currentVersionId;
  const justCreatedProjectIdRef = useRef<string | null>(null);
  const streamProjectIdRef = useRef<string | null>(null);
  const messagesProjectIdRef = useRef(projectId);

  const endOfMessagesRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const focusedDraft = useRef(0);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/projects/__placeholder__/chat",
        fetch: async (_url, init) => {
          const targetProjectId = streamProjectIdRef.current;
          if (!targetProjectId) {
            return new Response(
              JSON.stringify({ message: "未选中项目，请重试。" }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            );
          }
          return fetch(`/api/projects/${targetProjectId}/chat`, init);
        },
      }),
    []
  );

  const {
    messages,
    setMessages,
    sendMessage,
    status,
    error,
    clearError,
  } = useChat({
    id: "atoms-workbench-chat",
    transport,
    onData: (part) => {
      const p = part as unknown as { type?: string; data?: RunStreamEventData };
      if (!p || !p.data) return;

      const targetProjectId = streamProjectIdRef.current;
      if (!targetProjectId) return;
      const isCurrentProject = targetProjectId === projectIdRef.current;
      const data = p.data;

      if (p.type === "data-run-status" && isCurrentProject) {
        onSaveStatusChange("saving");
      } else if (p.type === "data-version-saved" && isCurrentProject) {
        if (data.savedVersionId && data.files && typeof data.versionNumber === "number") {
          baseVersionIdRef.current = data.savedVersionId;
          onSaveStatusChange("saved");
          onVersionSaved({
            projectId: targetProjectId,
            versionId: data.savedVersionId,
            versionNumber: data.versionNumber,
            summary: data.versionSummary ?? "已保存新版本",
            files: data.files,
          });
        }
      } else if (p.type === "data-run-finished") {
        if (isCurrentProject) {
          if (data.status === "completed") {
            onSaveStatusChange("saved");
            setLocalError(null);
          } else if (data.status === "incomplete") {
            onSaveStatusChange("incomplete");
            setLocalError(data.errorMessage ?? "本轮未完成版本保存，已保留上一版本。");
          } else if (data.status === "interrupted") {
            onSaveStatusChange("interrupted");
            setLocalError(data.errorMessage ?? "任务已中断，已保留上一版本，可点击重试。");
          } else {
            onSaveStatusChange("failed");
            setLocalError(data.errorMessage ?? "生成失败，已保留上一版本，可点击重试。");
          }
        }
        onRunFinished({
          projectId: targetProjectId,
          status: data.status,
          savedVersionId: data.savedVersionId,
          quota: data.quota,
          errorMessage: data.errorMessage,
        });
      }
    },
    onError: (err) => {
      if (streamProjectIdRef.current !== projectIdRef.current) return;
      setLocalError(parseErrorText(err.message));
      onSaveStatusChange("failed");
    },
  });

  const visibleMessages = messagesProjectIdRef.current === projectId
    ? messages
    : toInitialUiMessages(persistedMessages);

  const isStreaming =
    status === "submitted" || status === "streaming" || isCreatingProject;
  const isBusy = isStreaming || Boolean(activeRun);
  const inputDisabled = !authReady || isBusy;
  const isNewDraft = !projectId && draftRequest > 0;

  useEffect(() => {
    if (isNewDraft && !inputDisabled && focusedDraft.current !== draftRequest) {
      inputRef.current?.focus();
      focusedDraft.current = draftRequest;
    }
  }, [draftRequest, inputDisabled, isNewDraft]);

  useEffect(() => {
    onGeneratingChange(isBusy);
  }, [isBusy, onGeneratingChange]);

  useEffect(() => {
    if (projectId !== justCreatedProjectIdRef.current) {
      setLastSubmittedPrompt(null);
      setLocalError(null);
      clearError();
    }
  }, [projectId, clearError]);

  // Synchronize persisted messages when switching projects or reloading project detail
  useEffect(() => {
    if (status === "submitted" || status === "streaming" || isCreatingProject) return;
    // Avoid clearing live messages during the initial null -> newlyCreatedProject transition before DB reload finishes
    if (
      projectId &&
      justCreatedProjectIdRef.current === projectId &&
      persistedMessages.length === 0
    ) {
      return;
    }
    if (persistedMessages.length > 0 && justCreatedProjectIdRef.current === projectId) {
      justCreatedProjectIdRef.current = null;
    }
    messagesProjectIdRef.current = projectId;
    setMessages(toInitialUiMessages(persistedMessages));
    if (
      latestRun &&
      (latestRun.status === "failed" ||
        latestRun.status === "incomplete" ||
        latestRun.status === "interrupted") &&
      latestRun.error_message
    ) {
      setLocalError(latestRun.error_message);
    } else {
      setLocalError(null);
    }
  }, [projectId, persistedMessages, latestRun, setMessages, status, isCreatingProject]);

  useEffect(() => {
    endOfMessagesRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [visibleMessages.length, status]);

  const submitPrompt = async (
    text: string,
    options?: { mode?: "generate" | "repair"; compileError?: string }
  ) => {
    const trimmed = text.trim();
    if (!trimmed || !authReady || isBusy || streamProjectIdRef.current) return;

    const mode = options?.mode ?? "generate";
    const compileError = options?.compileError;

    setLocalError(null);
    clearError();
    setLastSubmittedPrompt({ text: trimmed, mode, compileError });

    let targetProjectId = projectIdRef.current;
    let targetBaseVersionId = baseVersionIdRef.current;

    if (!targetProjectId) {
      setIsCreatingProject(true);
      try {
        const created = await onEnsureProject(trimmed);
        targetProjectId = created.projectId;
        targetBaseVersionId = created.baseVersionId;
        justCreatedProjectIdRef.current = targetProjectId;
        projectIdRef.current = targetProjectId;
        baseVersionIdRef.current = targetBaseVersionId;
      } catch (err) {
        setLocalError(err instanceof Error ? err.message : "创建项目失败");
        setIsCreatingProject(false);
        return;
      } finally {
        setIsCreatingProject(false);
      }
    }

    onSaveStatusChange("saving");
    const requestId = generateRequestId();
    setInputValue("");

    streamProjectIdRef.current = targetProjectId;
    messagesProjectIdRef.current = targetProjectId;
    try {
      await sendMessage(
        { text: trimmed },
        {
          body: {
            requestId,
            baseVersionId: targetBaseVersionId,
            message: trimmed,
            mode,
            compileError,
          },
        }
      );
    } finally {
      streamProjectIdRef.current = null;
    }
  };

  // Trigger repair request when user clicks "修复错误" in Sandpack preview
  useEffect(() => {
    if (!pendingRepairPrompt || isBusy) return;
    const errorDetail = pendingRepairPrompt.error;
    onConsumeRepairPrompt();
    void submitPrompt(
      "请修复当前应用的预览编译错误，并保留已有全部功能。",
      {
        mode: "repair",
        compileError: errorDetail,
      }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRepairPrompt, isBusy]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(inputValue);
    }
  };

  const handleRetry = () => {
    if (lastSubmittedPrompt) {
      void submitPrompt(lastSubmittedPrompt.text, {
        mode: lastSubmittedPrompt.mode,
        compileError: lastSubmittedPrompt.compileError,
      });
      return;
    }
    const lastUserMsg = [...persistedMessages]
      .reverse()
      .find((m) => m.role === "user");
    if (lastUserMsg?.content) {
      void submitPrompt(lastUserMsg.content);
    }
  };

  const visibleError = localError || (error ? parseErrorText(error.message) : null);

  return (
    <section
      className="flex h-full min-h-0 w-full lg:w-[400px] xl:w-[440px] shrink-0 flex-col border-r border-[#1e2738] bg-[#0d111a]"
      data-testid="chat-panel"
    >
      {/* Chat header */}
      <div className="flex items-center justify-between border-b border-[#1e2738] px-4 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-100">
            {projectName || (isNewDraft ? "新项目草稿" : "新建对话工作台")}
          </div>
          <div className="text-[11px] text-slate-400">
            {isNewDraft ? "发送第一条需求后，项目会出现在左侧列表。" : "单 Agent 工具循环 · 最多 8 步 / 120 秒"}
          </div>
        </div>
        {isBusy && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-500/35 bg-indigo-500/15 px-2.5 py-0.5 text-[11px] text-indigo-200">
            <Loader2 className="h-3 w-3 animate-spin" />
            生成中
          </span>
        )}
      </div>

      {/* Messages / Welcome */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {visibleMessages.length === 0 ? (
          <div className="space-y-4 pt-2">
            <div className="rounded-2xl border border-[#222d42] bg-[#111725] p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Sparkles className="h-4 w-4 text-indigo-400" />
                用自然语言描述你想做的 React 应用
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                Agent 会按「读取项目 → 写入并校验草稿 → 保存不可变版本 → 返回摘要」顺序执行，仅在完整保存后更新右侧 Sandpack 预览。
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-400">
                示例提示词（点击仅填入输入框，由你确认后发送）
              </div>
              <div className="space-y-2" data-testid="example-prompts">
                {EXAMPLE_PROMPTS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`example-prompt-${item.id}`}
                    onClick={() => setInputValue(item.prompt)}
                    className="w-full rounded-xl border border-[#212b3f] bg-[#101622] p-3 text-left transition-all hover:border-indigo-500/50 hover:bg-[#151d2e] cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-slate-100">
                      {item.title}
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400">
                      {item.description}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          visibleMessages.map((msg) => {
            const isUser = msg.role === "user";
            return (
              <div
                key={msg.id}
                className={cn(
                  "flex gap-2.5",
                  isUser ? "flex-row-reverse" : "flex-row"
                )}
                data-testid={`chat-message-${msg.role}`}
              >
                <div
                  className={cn(
                    "mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border",
                    isUser
                      ? "border-indigo-500/40 bg-indigo-500/20 text-indigo-200"
                      : "border-[#253147] bg-[#141c2b] text-slate-300"
                  )}
                >
                  {isUser ? (
                    <User className="h-3.5 w-3.5" />
                  ) : (
                    <Bot className="h-3.5 w-3.5" />
                  )}
                </div>

                <div
                  className={cn(
                    "min-w-0 max-w-[85%] space-y-1.5",
                    isUser ? "items-end text-right" : "items-start"
                  )}
                >
                  {(msg.parts ?? []).map((part, idx) => {
                    const p = part as unknown as Record<string, unknown>;
                    if (p.type === "text" && typeof p.text === "string" && p.text.trim()) {
                      return (
                        <div
                          key={idx}
                          className={cn(
                            "rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap break-words text-left",
                            isUser
                              ? "bg-indigo-600 text-white"
                              : "border border-[#202a3d] bg-[#121826] text-slate-200"
                          )}
                        >
                          {p.text}
                        </div>
                      );
                    }
                    if (extractToolName(p as { type: string })) {
                      return (
                        <ToolPartCard
                          key={idx}
                          part={p as { type: string }}
                        />
                      );
                    }
                    return null;
                  })}
                </div>
              </div>
            );
          })
        )}

        {activeRun && !isStreaming && (
          <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-3 text-xs text-amber-200">
            检测到该项目存在运行中的任务，请稍候刷新查看结果；若超过 120 秒未完成将自动标记为中断并允许重试。
          </div>
        )}

        {visibleError && (
          <div
            className="rounded-xl border border-red-500/35 bg-red-950/30 p-3 text-xs text-red-200 space-y-2"
            data-testid="chat-error-banner"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <div className="leading-relaxed">{visibleError}</div>
            </div>
            {(lastSubmittedPrompt ||
              persistedMessages.some((m) => m.role === "user")) && (
              <div className="flex justify-end">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleRetry}
                  disabled={isBusy}
                  data-testid="retry-generation-btn"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  重试本轮
                </Button>
              </div>
            )}
          </div>
        )}

        <div ref={endOfMessagesRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submitPrompt(inputValue);
        }}
        className="border-t border-[#1e2738] bg-[#0b0f17] p-3"
      >
        <div className="space-y-2">
          <Textarea
            ref={inputRef}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={inputDisabled}
            placeholder={
              !authReady
                ? "正在建立免注册访客会话，请稍候…"
                : isBusy
                  ? "当前项目正在生成中，仍可在右侧查看已有代码与版本…"
                  : "描述你的应用需求或追加修改（Enter 发送，Shift+Enter 换行）…"
            }
            data-testid="chat-input"
            aria-label="应用需求输入框"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500">
              React + TypeScript + 普通 CSS · 浏览器沙箱预览
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={inputDisabled || !inputValue.trim()}
              data-testid="chat-send-btn"
            >
              {isBusy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  执行中
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  发送
                </>
              )}
            </Button>
          </div>
        </div>
      </form>
    </section>
  );
}
