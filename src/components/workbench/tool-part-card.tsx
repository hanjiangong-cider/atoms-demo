"use client";

import React from "react";
import {
  CheckCircle2,
  FileCode2,
  FolderSearch,
  Loader2,
  Save,
  XCircle,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface ToolPartLike {
  type: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

const TOOL_LABELS: Record<string, { label: string; icon: React.ReactNode }> = {
  read_project: {
    label: "读取项目代码",
    icon: <FolderSearch className="h-3.5 w-3.5 text-sky-400" />,
  },
  write_files: {
    label: "写入并校验草稿",
    icon: <FileCode2 className="h-3.5 w-3.5 text-indigo-400" />,
  },
  save_version: {
    label: "保存不可变版本",
    icon: <Save className="h-3.5 w-3.5 text-emerald-400" />,
  },
};

export function extractToolName(part: ToolPartLike): string | null {
  if (typeof part.toolName === "string" && part.toolName) {
    return part.toolName;
  }
  if (typeof part.type === "string" && part.type.startsWith("tool-")) {
    return part.type.slice("tool-".length);
  }
  return null;
}

export function ToolPartCard({ part }: { part: ToolPartLike }) {
  const toolName = extractToolName(part);
  if (!toolName) return null;

  const meta = TOOL_LABELS[toolName] ?? {
    label: toolName,
    icon: <FileCode2 className="h-3.5 w-3.5 text-slate-400" />,
  };

  const output = part.output as Record<string, unknown> | undefined;
  const input = part.input as Record<string, unknown> | undefined;
  const isError =
    part.state === "output-error" ||
    (output && typeof output === "object" && output.ok === false);
  const isDone =
    part.state === "output-available" ||
    part.state === "result" ||
    Boolean(output);

  const modifiedPaths = Array.isArray(output?.modifiedPaths)
    ? (output.modifiedPaths as string[])
    : Array.isArray(input?.files)
      ? (input.files as Array<{ path?: string }>)
          .map((f) => f.path)
          .filter((p): p is string => Boolean(p))
      : [];

  const issues = Array.isArray(output?.issues)
    ? (output.issues as Array<{ path?: string; message?: string }>)
    : [];

  return (
    <div
      className={cn(
        "my-1.5 rounded-xl border px-3 py-2 text-xs transition-colors",
        isError
          ? "border-red-500/35 bg-red-950/25 text-red-200"
          : isDone
            ? "border-[#243149] bg-[#111826] text-slate-200"
            : "border-indigo-500/35 bg-indigo-950/25 text-indigo-100"
      )}
      data-testid={`tool-card-${toolName}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-medium">
          {meta.icon}
          <span>{meta.label}</span>
          <span className="font-mono text-[10px] text-slate-400">{toolName}</span>
        </div>
        <div className="flex items-center gap-1 text-[11px]">
          {isError ? (
            <span className="inline-flex items-center gap-1 text-red-300">
              <XCircle className="h-3.5 w-3.5" />
              未通过
            </span>
          ) : isDone ? (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              已完成
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-indigo-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              执行中
            </span>
          )}
        </div>
      </div>

      {toolName === "read_project" && isDone && output && (
        <div className="mt-1.5 text-[11px] text-slate-400">
          当前基准版本：v{String(output.currentVersionNumber ?? 1)} · 文件数：
          {output.files && typeof output.files === "object"
            ? Object.keys(output.files).length
            : 0}
        </div>
      )}

      {toolName === "write_files" && modifiedPaths.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {modifiedPaths.map((p) => (
            <span
              key={p}
              className="rounded bg-[#1b2437] px-1.5 py-0.5 font-mono text-[11px] text-indigo-200"
            >
              {p}
            </span>
          ))}
        </div>
      )}

      {toolName === "save_version" && isDone && output?.ok === true && (
        <div className="mt-1.5 text-[11px] text-emerald-300">
          已提交版本 v{String(output.versionNumber ?? "")}
          {output.summary ? ` — ${String(output.summary)}` : ""}
        </div>
      )}

      {isError && (
        <div className="mt-1.5 space-y-1 text-[11px] text-red-200">
          {typeof output?.error === "string" && <div>{output.error}</div>}
          {typeof output?.message === "string" && <div>{output.message}</div>}
          {typeof part.errorText === "string" && <div>{part.errorText}</div>}
          {issues.length > 0 && (
            <ul className="list-disc pl-4 space-y-0.5 text-red-300">
              {issues.slice(0, 4).map((issue, idx) => (
                <li key={idx}>
                  {issue.path ? `${issue.path}: ` : ""}
                  {issue.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
