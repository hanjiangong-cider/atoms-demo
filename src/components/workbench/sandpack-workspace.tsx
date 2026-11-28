"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  SandpackLayout,
  SandpackPreview,
  SandpackProvider,
  useSandpack,
} from "@codesandbox/sandpack-react";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Eye,
  FileCode,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FIXED_TEMPLATE_FILES } from "@/lib/template/default-files";
import { cn, formatRelativeTime } from "@/lib/utils";
import type {
  PreviewStatus,
  ProjectFiles,
  VersionRecord,
  VersionSummary,
} from "@/lib/types";

export type WorkspaceTab = "preview" | "code" | "versions";

interface SandpackWorkspaceProps {
  projectId: string | null;
  currentVersion: VersionRecord | null;
  inspectedVersion: VersionRecord | null;
  versions: VersionSummary[];
  activeTab: WorkspaceTab;
  isGenerating: boolean;
  isRestoring: boolean;
  previewStatus: PreviewStatus;
  previewError: string | null;
  onTabChange: (tab: WorkspaceTab) => void;
  onPreviewStatusChange: (status: PreviewStatus, errorMessage: string | null) => void;
  onRequestRepair: (errorMessage: string) => void;
  onInspectVersion: (versionId: string) => void;
  onClearInspect: () => void;
  onRestoreVersion: (versionId: string) => void;
}

function formatSandpackError(msg: Record<string, unknown>): string {
  const title = typeof msg.title === "string" ? msg.title : "";
  const message = typeof msg.message === "string" ? msg.message : "";
  const filePath = typeof msg.path === "string" ? msg.path : "";
  const line = typeof msg.line === "number" ? `:${msg.line}` : "";
  const col = typeof msg.column === "number" ? `:${msg.column}` : "";
  const loc = filePath ? `${filePath}${line}${col}\n` : "";
  return `${loc}${title ? `${title}: ` : ""}${message || "预览编译或运行失败"}`.trim();
}

function SandpackStatusBridge({
  versionKey,
  providerKey,
  editableFiles,
  onStatus,
}: {
  versionKey: string;
  providerKey: string;
  editableFiles: ProjectFiles;
  onStatus: (status: PreviewStatus, error: string | null) => void;
}) {
  const { sandpack, listen } = useSandpack();
  const hasCompiledErrorRef = useRef(false);
  const receivedAnyBundlerMsgRef = useRef(false);
  const lastSyncedVersionRef = useRef<string | null>(null);
  const lastEditablePathsRef = useRef<string[]>(Object.keys(editableFiles));
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const sandpackRef = useRef(sandpack);
  sandpackRef.current = sandpack;

  // Cold-boot unreachable timeout per iframe mount (providerKey)
  useEffect(() => {
    receivedAnyBundlerMsgRef.current = false;
    lastSyncedVersionRef.current = versionKey;
    lastEditablePathsRef.current = Object.keys(editableFiles);

    const timer = window.setTimeout(() => {
      if (!receivedAnyBundlerMsgRef.current) {
        onStatusRef.current(
          "unreachable",
          "Sandpack 外部预览沙箱加载超时或资源不可达，请检查网络连接后点击重载预览。"
        );
      }
    }, 46000);

    return () => {
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerKey]);

  // Hot-update files in-place once the bundler iframe is running, without tearing it down
  useEffect(() => {
    if (lastSyncedVersionRef.current === versionKey) {
      return;
    }

    hasCompiledErrorRef.current = false;
    onStatusRef.current("loading", null);

    if (sandpack.status !== "running") {
      return;
    }

    const sp = sandpackRef.current;
    const prevPaths = lastEditablePathsRef.current;
    const nextPaths = Object.keys(editableFiles);

    for (const oldPath of prevPaths) {
      if (!(oldPath in editableFiles)) {
        sp.deleteFile(oldPath, false);
      }
    }

    for (const [k, v] of Object.entries(editableFiles)) {
      sp.updateFile(k, v, true);
    }

    lastSyncedVersionRef.current = versionKey;
    lastEditablePathsRef.current = nextPaths;
  }, [versionKey, editableFiles, sandpack.status]);

  // Re-attach listener once Sandpack transitions from idle/initial to running so the registered iframe client is observed
  useEffect(() => {
    const unsubscribe = listen((msg) => {
      const m = msg as unknown as Record<string, unknown>;
      const type = String(m.type ?? "");
      if (type && type !== "resize") {
        receivedAnyBundlerMsgRef.current = true;
      }

      if (type === "start") {
        hasCompiledErrorRef.current = false;
        onStatusRef.current("loading", null);
      } else if (
        (type === "action" && m.action === "show-error") ||
        type === "error"
      ) {
        hasCompiledErrorRef.current = true;
        onStatusRef.current("error", formatSandpackError(m));
      } else if (type === "status") {
        const st = String(m.status ?? "");
        if (st === "timeout") {
          onStatusRef.current(
            "unreachable",
            "Sandpack 预览沙箱响应超时，请点击重载预览重试。"
          );
        }
      } else if (type === "done") {
        const compError = Boolean(m.compilatonError || m.compilationError);
        if (compError || hasCompiledErrorRef.current) {
          if (!hasCompiledErrorRef.current) {
            onStatusRef.current(
              "error",
              "应用编译失败，请查看错误详情或点击「修复错误」。"
            );
          }
        } else {
          onStatusRef.current("ready", null);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [providerKey, listen, sandpack.status]);

  useEffect(() => {
    if (sandpack.error) {
      hasCompiledErrorRef.current = true;
      receivedAnyBundlerMsgRef.current = true;
      onStatusRef.current(
        "error",
        sandpack.error.message || "应用编译失败，请点击「修复错误」。"
      );
    } else if (sandpack.status === "timeout") {
      onStatusRef.current(
        "unreachable",
        "Sandpack 外部预览沙箱加载超时或资源不可达，请点击重载预览。"
      );
    }
  }, [sandpack.error, sandpack.status]);

  return null;
}

export function SandpackWorkspace({
  projectId,
  currentVersion,
  inspectedVersion,
  versions,
  activeTab,
  isGenerating,
  isRestoring,
  previewStatus,
  previewError,
  onTabChange,
  onPreviewStatusChange,
  onRequestRepair,
  onInspectVersion,
  onClearInspect,
  onRestoreVersion,
}: SandpackWorkspaceProps) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [selectedFile, setSelectedFile] = useState<string>("/App.tsx");
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const displayedVersion = inspectedVersion ?? currentVersion;
  const isInspectingHistory = Boolean(
    inspectedVersion && currentVersion && inspectedVersion.id !== currentVersion.id
  );

  const editableFiles: ProjectFiles = useMemo(
    () => displayedVersion?.files ?? {},
    [displayedVersion]
  );

  const allFiles: Record<string, { code: string; readOnly?: boolean }> = useMemo(() => {
    const merged: Record<string, { code: string; readOnly?: boolean }> = {};
    for (const [k, v] of Object.entries(FIXED_TEMPLATE_FILES)) {
      merged[k] = { code: v, readOnly: true };
    }
    for (const [k, v] of Object.entries(editableFiles)) {
      merged[k] = { code: v, readOnly: true };
    }
    return merged;
  }, [editableFiles]);

  const sortedEditablePaths = useMemo(
    () => Object.keys(editableFiles).sort(),
    [editableFiles]
  );
  const sortedFixedPaths = useMemo(
    () => Object.keys(FIXED_TEMPLATE_FILES).sort(),
    []
  );

  useEffect(() => {
    if (!(selectedFile in editableFiles) && !(selectedFile in FIXED_TEMPLATE_FILES)) {
      setSelectedFile("/App.tsx");
    }
  }, [editableFiles, selectedFile]);

  const versionKey = `${projectId ?? "empty"}:${displayedVersion?.id ?? "none"}`;
  const providerKey = `sp:${reloadNonce}`;

  const initialFilesRef = useRef<{
    key: string;
    files: Record<string, { code: string; readOnly?: boolean }>;
  } | null>(null);

  // Only capture initial files once a real version with /App.tsx exists
  if (
    displayedVersion &&
    (!initialFilesRef.current || initialFilesRef.current.key !== providerKey)
  ) {
    initialFilesRef.current = { key: providerKey, files: allFiles };
  }

  const selectedCode =
    editableFiles[selectedFile] ?? FIXED_TEMPLATE_FILES[selectedFile] ?? "";

  const handleCopyCode = async () => {
    if (!selectedCode) return;
    try {
      await navigator.clipboard.writeText(selectedCode);
      setCopiedPath(selectedFile);
      window.setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      // Clipboard API unavailable
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-1 flex-col bg-[#0b0f17]">
      {/* Top workspace tab bar */}
      <div className="flex items-center justify-between gap-2 border-b border-[#1e2738] bg-[#0d121c] px-3.5 py-2">
        <Tabs
          value={activeTab}
          onValueChange={(v) => onTabChange(v as WorkspaceTab)}
        >
          <TabsList>
            <TabsTrigger value="preview" data-testid="tab-preview">
              <Eye className="h-3.5 w-3.5" />
              预览
            </TabsTrigger>
            <TabsTrigger value="code" data-testid="tab-code">
              <Code2 className="h-3.5 w-3.5" />
              代码
            </TabsTrigger>
            <TabsTrigger value="versions" data-testid="tab-versions">
              <History className="h-3.5 w-3.5" />
              版本 ({versions.length})
            </TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex items-center gap-2">
          {displayedVersion && (
            <span className="hidden sm:inline-block font-mono text-xs text-slate-400">
              v{displayedVersion.version_number}
              {isInspectingHistory ? "（历史快照）" : ""}
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
            disabled={!displayedVersion}
            title="重新加载预览"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">重载</span>
          </Button>
        </div>
      </div>

      {/* Historical inspection banner */}
      {isInspectingHistory && inspectedVersion && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-950/30 px-4 py-2 text-xs text-amber-200"
          data-testid="history-inspect-banner"
        >
          <div>
            正在查看历史版本{" "}
            <strong className="font-mono">v{inspectedVersion.version_number}</strong>
            ：{inspectedVersion.summary || "历史快照"}
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={onClearInspect}
            >
              返回当前版本
            </Button>
            <Button
              size="sm"
              variant="default"
              disabled={isGenerating || isRestoring}
              onClick={() => onRestoreVersion(inspectedVersion.id)}
              data-testid="banner-restore-btn"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复此版本
            </Button>
          </div>
        </div>
      )}

      {/* Main workspace body */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        {!displayedVersion ? (
          <div className="flex h-full flex-col items-center justify-center p-8 text-center">
            <div className="max-w-md rounded-2xl border border-[#222d42] bg-[#101622] p-6">
              <Eye className="mx-auto mb-3 h-8 w-8 text-indigo-400" />
              <h3 className="text-base font-semibold text-slate-100">
                实时浏览器预览区
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                提交应用需求后，Agent 会在服务端通过工具调用生成并保存完整 React + TypeScript 代码，随后在左侧 Sandpack 浏览器沙箱中编译预览。
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* PREVIEW TAB (kept mounted when preview active, hidden cleanly when viewing code/versions) */}
            <div
              className={cn(
                "flex h-full min-h-0 flex-col",
                activeTab === "preview" ? "flex" : "hidden"
              )}
              data-testid="preview-panel"
            >
              {(previewStatus === "error" || previewStatus === "unreachable") && (
                <div
                  className="flex flex-wrap items-start justify-between gap-3 border-b border-red-500/35 bg-red-950/35 px-4 py-3 text-xs text-red-100"
                  data-testid="preview-error-banner"
                >
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                    <div className="min-w-0 space-y-1">
                      <div className="font-semibold text-red-200">
                        {previewStatus === "unreachable"
                          ? "预览环境资源不可达"
                          : "应用编译或运行失败（已保留当前已保存快照）"}
                      </div>
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-md bg-black/40 p-2 font-mono text-[11px] text-red-200/95">
                        {previewError || "预览编译异常"}
                      </pre>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {previewStatus === "error" && !isInspectingHistory && (
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={isGenerating}
                        onClick={() =>
                          onRequestRepair(previewError || "预览编译失败")
                        }
                        data-testid="repair-error-btn"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                        修复错误
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setReloadNonce((n) => n + 1)}
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      重载预览
                    </Button>
                    {versions.length > 1 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onTabChange("versions")}
                      >
                        查看版本回退
                      </Button>
                    )}
                  </div>
                </div>
              )}

              <div className="atoms-sandpack-wrapper relative flex-1 min-h-0">
                <SandpackProvider
                  key={providerKey}
                  template="react-ts"
                  theme="dark"
                  files={initialFilesRef.current?.files ?? allFiles}
                  options={{
                    autorun: true,
                    autoReload: true,
                    recompileMode: "immediate",
                    initMode: "immediate",
                    bundlerTimeOut: 45000,
                  }}
                >
                  <SandpackStatusBridge
                    versionKey={versionKey}
                    providerKey={providerKey}
                    editableFiles={editableFiles}
                    onStatus={onPreviewStatusChange}
                  />
                  <SandpackLayout>
                    <SandpackPreview
                      showOpenInCodeSandbox={false}
                      showRefreshButton={true}
                      showNavigator={false}
                    />
                  </SandpackLayout>
                </SandpackProvider>
              </div>
            </div>

            {/* READ-ONLY CODE TAB */}
            {activeTab === "code" && (
              <div
                className="flex h-full min-h-0 flex-col sm:flex-row"
                data-testid="code-panel"
              >
                <div className="w-full sm:w-56 shrink-0 border-b sm:border-b-0 sm:border-r border-[#1e2738] bg-[#0c111b] overflow-y-auto p-2.5 space-y-3">
                  <div>
                    <div className="mb-1.5 px-2 text-[11px] font-medium text-slate-400">
                      生成应用代码（只读）
                    </div>
                    <div className="space-y-0.5">
                      {sortedEditablePaths.map((filePath) => (
                        <button
                          key={filePath}
                          type="button"
                          onClick={() => setSelectedFile(filePath)}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-xs transition-colors cursor-pointer",
                            selectedFile === filePath
                              ? "bg-indigo-500/20 text-indigo-200"
                              : "text-slate-300 hover:bg-[#161e2e]"
                          )}
                        >
                          <FileCode className="h-3.5 w-3.5 shrink-0 text-indigo-400" />
                          <span className="truncate">{filePath}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 px-2 text-[11px] font-medium text-slate-500">
                      平台固定模板
                    </div>
                    <div className="space-y-0.5">
                      {sortedFixedPaths.map((filePath) => (
                        <button
                          key={filePath}
                          type="button"
                          onClick={() => setSelectedFile(filePath)}
                          className={cn(
                            "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left font-mono text-xs transition-colors cursor-pointer",
                            selectedFile === filePath
                              ? "bg-[#1d2638] text-slate-100"
                              : "text-slate-500 hover:bg-[#141b29] hover:text-slate-300"
                          )}
                        >
                          <Lock className="h-3 w-3 shrink-0" />
                          <span className="truncate">{filePath}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-1 min-w-0 flex-col bg-[#090d14]">
                  <div className="flex items-center justify-between border-b border-[#1e2738] px-4 py-2 text-xs">
                    <div className="flex items-center gap-2 font-mono text-slate-300">
                      <span>{selectedFile}</span>
                      <Badge variant="secondary">只读</Badge>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleCopyCode}
                    >
                      {copiedPath === selectedFile ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          复制代码
                        </>
                      )}
                    </Button>
                  </div>
                  <div className="flex-1 overflow-auto p-4">
                    <pre
                      className="font-mono text-xs leading-6 text-slate-200 whitespace-pre"
                      data-testid="readonly-code-content"
                    >
                      {selectedCode}
                    </pre>
                  </div>
                </div>
              </div>
            )}

            {/* VERSIONS TAB */}
            {activeTab === "versions" && (
              <div
                className="h-full overflow-y-auto p-4 space-y-2.5"
                data-testid="versions-panel"
              >
                <div className="flex items-center justify-between pb-1">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      版本历史快照
                    </h3>
                    <p className="text-xs text-slate-400">
                      每个版本均不可变；点击「恢复此版本」会基于该快照生成新版本，完整保留全部历史。
                    </p>
                  </div>
                </div>

                {versions.map((ver) => {
                  const isCurrent = currentVersion?.id === ver.id;
                  const isInspected = inspectedVersion?.id === ver.id;
                  return (
                    <div
                      key={ver.id}
                      data-testid={`version-item-v${ver.version_number}`}
                      className={cn(
                        "rounded-xl border p-3.5 transition-colors",
                        isCurrent
                          ? "border-indigo-500/45 bg-indigo-500/10"
                          : isInspected
                            ? "border-amber-500/45 bg-amber-500/10"
                            : "border-[#212b3f] bg-[#101622] hover:border-[#2e3c57]"
                      )}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold text-white">
                              v{ver.version_number}
                            </span>
                            {isCurrent && (
                              <Badge variant="default">当前版本</Badge>
                            )}
                            {ver.restored_from_version_id && (
                              <Badge variant="warning">版本恢复</Badge>
                            )}
                            <span className="text-xs text-slate-500">
                              {formatRelativeTime(ver.created_at)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-300 break-words">
                            {ver.summary || "版本快照"}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              if (isCurrent) {
                                onClearInspect();
                                onTabChange("preview");
                              } else {
                                onInspectVersion(ver.id);
                              }
                            }}
                            data-testid={`inspect-version-v${ver.version_number}`}
                          >
                            <Eye className="h-3.5 w-3.5" />
                            查看
                          </Button>
                          {!isCurrent && (
                            <Button
                              size="sm"
                              variant="default"
                              disabled={isGenerating || isRestoring}
                              onClick={() => onRestoreVersion(ver.id)}
                              data-testid={`restore-version-v${ver.version_number}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              恢复此版本
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
