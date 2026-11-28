import {
  stepCountIs,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
} from "ai";
import { z } from "zod";
import type { ProjectFiles, VersionRecord } from "@/lib/types";
import {
  MAX_EDITABLE_FILES,
  MAX_TOTAL_BYTES,
  validateAndMergeDraftFiles,
  type FilePatchInput,
} from "@/lib/validation/project-files";
import {
  MAX_AGENT_STEPS,
  RUN_TIMEOUT_MS,
  buildAgentSystemPrompt,
  getWebDevGuide,
} from "@/lib/agent/config";

export interface SaveVersionHandlerResult {
  ok: boolean;
  alreadySaved?: boolean;
  version?: VersionRecord;
  error?: string;
}

export interface AgentRunContext {
  projectId: string;
  projectName: string;
  runId: string;
  baseVersion: VersionRecord;
  model: LanguageModel;
  messages: ModelMessage[];
  timeoutMs?: number;
  maxSteps?: number;
  onSaveVersion: (
    files: ProjectFiles,
    summary: string
  ) => Promise<SaveVersionHandlerResult>;
  onVersionCommitted?: (version: VersionRecord) => void;
}

export interface AgentLoopState {
  hasReadProject: boolean;
  hasValidDraft: boolean;
  draftFiles: ProjectFiles;
  savedVersion: VersionRecord | null;
  saveError: string | null;
}

export function createAgentToolsAndState(ctx: AgentRunContext) {
  const guide = getWebDevGuide();
  const state: AgentLoopState = {
    hasReadProject: false,
    hasValidDraft: false,
    draftFiles: { ...ctx.baseVersion.files },
    savedVersion: null,
    saveError: null,
  };

  const tools = {
    read_project: tool({
      description:
        "读取当前项目的最新代码文件、当前版本信息以及固定模板与开发规范摘要。每轮修改前必须先调用此工具。",
      inputSchema: z.object({}),
      execute: async () => {
        state.hasReadProject = true;
        return {
          projectName: ctx.projectName,
          currentVersionId: ctx.baseVersion.id,
          currentVersionNumber: ctx.baseVersion.version_number,
          currentVersionSummary: ctx.baseVersion.summary,
          editableConstraints: {
            maxFiles: MAX_EDITABLE_FILES,
            maxTotalBytes: MAX_TOTAL_BYTES,
            allowedExtensions: [".ts", ".tsx", ".css"],
            allowedExternalModules: ["react", "react-dom"],
            requiredEntry: "/App.tsx (default export)",
            fixedReadOnlyFiles: [
              "/package.json",
              "/public/index.html",
              "/index.tsx",
              "/tsconfig.json",
            ],
          },
          guideSummary:
            "使用 React + TypeScript + 普通 CSS；严禁外部 npm 包和 URL 导入；保留已有全部功能；写完后必须调用 save_version。",
          files: state.draftFiles,
        };
      },
    }),

    write_files: tool({
      description:
        "将修改或新增的文件合并到本轮草稿，并立即执行路径、扩展名、大小、导入与 TypeScript 语法检查。若返回错误，请修正后重新调用。",
      inputSchema: z.object({
        files: z
          .array(
            z.object({
              path: z
                .string()
                .describe("项目内文件路径，例如 /App.tsx、/styles.css、/components/BookItem.tsx"),
              content: z.string().describe("完整的文件代码内容，不可省略"),
              delete: z
                .boolean()
                .optional()
                .describe("为 true 时删除该文件（不允许删除 /App.tsx）"),
            })
          )
          .min(1),
      }),
      execute: async ({ files }: { files: FilePatchInput[] }) => {
        if (state.savedVersion) {
          return {
            ok: false,
            error: "本轮已完成版本保存，不能再修改文件，请直接输出最终结果摘要。",
          };
        }

        const validation = validateAndMergeDraftFiles(state.draftFiles, files);
        if (!validation.valid) {
          return {
            ok: false,
            issues: validation.issues,
            message: `代码检查未通过（共 ${validation.issues.length} 项问题），请修正后重新调用 write_files。`,
          };
        }

        state.draftFiles = validation.files;
        state.hasValidDraft = true;
        return {
          ok: true,
          modifiedPaths: validation.modifiedPaths,
          deletedPaths: validation.deletedPaths,
          fileCount: validation.fileCount,
          totalBytes: validation.totalBytes,
          message: `已写入草稿并通过校验（${validation.modifiedPaths.join(", ")}），请调用 save_version 提交快照。`,
        };
      },
    }),

    save_version: tool({
      description:
        "将本轮已通过校验的草稿保存为不可变版本快照并更新项目当前版本。每个任务最多保存一次，保存完成后请直接输出中文结果摘要。",
      inputSchema: z.object({
        summary: z
          .string()
          .min(1)
          .max(200)
          .describe("简短清晰的中文版本摘要，说明本次新增或修改的内容"),
      }),
      execute: async ({ summary }: { summary: string }) => {
        if (state.savedVersion) {
          return {
            ok: true,
            alreadySaved: true,
            versionId: state.savedVersion.id,
            versionNumber: state.savedVersion.version_number,
            summary: state.savedVersion.summary,
            message: `版本 v${state.savedVersion.version_number} 已保存，请直接输出简洁中文摘要。`,
          };
        }

        if (!state.hasValidDraft) {
          return {
            ok: false,
            error: "当前尚未通过 write_files 写入有效草稿，请先调用 write_files。",
          };
        }

        const res = await ctx.onSaveVersion(state.draftFiles, summary.trim());
        if (!res.ok || !res.version) {
          state.saveError = res.error ?? "保存版本失败";
          return {
            ok: false,
            error: state.saveError,
          };
        }

        state.savedVersion = res.version;
        ctx.onVersionCommitted?.(res.version);
        return {
          ok: true,
          alreadySaved: Boolean(res.alreadySaved),
          versionId: res.version.id,
          versionNumber: res.version.version_number,
          summary: res.version.summary,
          message: `已提交版本 v${res.version.version_number}。请停止调用工具并用简洁中文总结本次修改。`,
        };
      },
    }),
  };

  const maxSteps = ctx.maxSteps ?? MAX_AGENT_STEPS;
  const timeoutMs = ctx.timeoutMs ?? RUN_TIMEOUT_MS;
  const abortController = new AbortController();
  const timeoutHandle = setTimeout(() => {
    abortController.abort(new Error("RUN_TIMEOUT"));
  }, timeoutMs);

  const result = streamText({
    model: ctx.model,
    system: buildAgentSystemPrompt(guide),
    messages: ctx.messages,
    tools,
    stopWhen: stepCountIs(maxSteps),
    abortSignal: abortController.signal,
    prepareStep: () => {
      if (state.savedVersion) {
        return {
          activeTools: [] as Array<keyof typeof tools>,
        };
      }
      if (!state.hasReadProject) {
        return {
          activeTools: ["read_project"] as Array<keyof typeof tools>,
        };
      }
      if (!state.hasValidDraft) {
        return {
          activeTools: ["read_project", "write_files"] as Array<keyof typeof tools>,
        };
      }
      return {
        activeTools: ["write_files", "save_version"] as Array<keyof typeof tools>,
      };
    },
    onFinish: () => {
      clearTimeout(timeoutHandle);
    },
    onError: () => {
      clearTimeout(timeoutHandle);
    },
  });

  return {
    result,
    state,
    cleanup: () => clearTimeout(timeoutHandle),
    abortController,
  };
}
