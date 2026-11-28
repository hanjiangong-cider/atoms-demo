"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  FolderKanban,
  Loader2,
  LogIn,
  MessageSquare,
  MonitorPlay,
  Shield,
  Sparkles,
  User,
  UserCheck,
  WifiOff,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AccountDialog,
  type AccountDialogMode,
} from "@/components/auth/account-dialog";
import { ProjectSidebar } from "@/components/workbench/project-sidebar";
import { ChatPanel } from "@/components/workbench/chat-panel";
import {
  SandpackWorkspace,
  type WorkspaceTab,
} from "@/components/workbench/sandpack-workspace";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { cn } from "@/lib/utils";
import type {
  CurrentAccountInfo,
  MessageRecord,
  PreviewStatus,
  ProjectDetailResponse,
  ProjectFiles,
  ProjectListItem,
  ProjectRecord,
  QuotaStatus,
  RunRecord,
  SaveStatus,
  VersionRecord,
  VersionSummary,
} from "@/lib/types";

const LAST_PROJECT_STORAGE_KEY = "atoms-demo:last-project-id";
const SIGNED_OUT_STORAGE_KEY = "atoms-demo:signed-out";
const PROJECT_DETAIL_CACHE_LIMIT = 8;

type MobilePane = "projects" | "chat" | "workspace";

export function AtomsWorkbench() {
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [account, setAccount] = useState<CurrentAccountInfo | null>(null);
  const [disabledMessage, setDisabledMessage] = useState<string | null>(null);
  const [signedOutMode, setSignedOutMode] = useState(false);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [accountDialogMode, setAccountDialogMode] = useState<AccountDialogMode>("login");

  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null);
  const [currentVersion, setCurrentVersion] = useState<VersionRecord | null>(null);
  const [inspectedVersion, setInspectedVersion] = useState<VersionRecord | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [latestRun, setLatestRun] = useState<RunRecord | null>(null);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);

  const [quota, setQuota] = useState<QuotaStatus>({
    usedToday: 0,
    dailyLimit: 20,
    remaining: 20,
  });

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>("loading");
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("preview");
  const [mobilePane, setMobilePane] = useState<MobilePane>("chat");
  const [isGenerating, setIsGenerating] = useState(false);
  const [restoringProjects, setRestoringProjects] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [draftRequest, setDraftRequest] = useState(0);
  const [projectLoadError, setProjectLoadError] = useState(false);
  const [pendingRepairPrompt, setPendingRepairPrompt] = useState<{
    id: string;
    error: string;
  } | null>(null);

  const activeProjectIdRef = useRef<string | null>(null);
  const sessionEpochRef = useRef(0);
  const loadSeqRef = useRef(0);
  const projectLoadController = useRef<AbortController | null>(null);
  const projectsListController = useRef<AbortController | null>(null);
  const projectDetails = useRef(new Map<string, ProjectDetailResponse>());
  const projectsListSeqRef = useRef(0);
  const inspectSeqRef = useRef(0);

  const isRestoring = selectedProjectId !== null && restoringProjects.has(selectedProjectId);

  const switchingProject = selectedProjectId !== null &&
    selectedProjectId !== activeProject?.id;
  const showProjectLoading = switchingProject && !projectLoadError;

  const applyProjectDetail = useCallback((detail: ProjectDetailResponse, fromCache = false) => {
    setActiveProject(detail.project);
    setCurrentVersion(detail.currentVersion);
    setVersions(detail.versions);
    setMessages(detail.messages);
    setLatestRun(detail.latestRun);
    setActiveRun(detail.activeRun);
    if (!fromCache) setQuota(detail.quota);

    if (detail.activeRun) {
      setSaveStatus("saving");
    } else if (detail.currentVersion) {
      if (detail.latestRun?.status === "failed") {
        setSaveStatus("failed");
      } else if (detail.latestRun?.status === "incomplete") {
        setSaveStatus("incomplete");
      } else if (detail.latestRun?.status === "interrupted") {
        setSaveStatus("interrupted");
      } else {
        setSaveStatus("saved");
      }
    } else {
      setSaveStatus("idle");
    }

    try {
      window.localStorage.setItem(LAST_PROJECT_STORAGE_KEY, detail.project.id);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const loadProjectDetail = useCallback(async (projectId: string, open = false) => {
    const epoch = sessionEpochRef.current;
    const seq = ++loadSeqRef.current;
    projectLoadController.current?.abort();
    const controller = new AbortController();
    projectLoadController.current = controller;
    activeProjectIdRef.current = projectId;
    setSelectedProjectId(projectId);
    if (open) setProjectLoadError(false);

    const cached = open ? projectDetails.current.get(projectId) : undefined;
    if (cached) applyProjectDetail(cached, true);

    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
      });
      if (epoch !== sessionEpochRef.current || seq !== loadSeqRef.current) return;
      if (!res.ok) {
        if ([401, 403, 404].includes(res.status)) {
          projectDetails.current.delete(projectId);
          setActiveProject(null);
          setProjectLoadError(true);
          return;
        }
        throw new Error("项目加载失败");
      }
      const detail = (await res.json()) as ProjectDetailResponse;
      if (epoch !== sessionEpochRef.current || seq !== loadSeqRef.current) return;

      const cache = projectDetails.current;
      cache.delete(projectId);
      if (!detail.activeRun) {
        cache.set(projectId, detail);
        const oldest = cache.keys().next().value;
        if (cache.size > PROJECT_DETAIL_CACHE_LIMIT && oldest) cache.delete(oldest);
      }
      applyProjectDetail(detail);
    } catch {
      if (open && !cached && epoch === sessionEpochRef.current && seq === loadSeqRef.current) {
        setProjectLoadError(true);
      }
    } finally {
      if (projectLoadController.current === controller) projectLoadController.current = null;
    }
  }, [applyProjectDetail]);

  const refreshProjectsList = useCallback(async (expectedEpoch?: number): Promise<{
    projects: ProjectListItem[];
    account: CurrentAccountInfo | null;
  } | null> => {
    const epoch = expectedEpoch ?? sessionEpochRef.current;
    const seq = ++projectsListSeqRef.current;
    projectsListController.current?.abort();
    const controller = new AbortController();
    projectsListController.current = controller;

    try {
      const res = await fetch("/api/projects", {
        cache: "no-store",
        signal: controller.signal,
      });

      // Discard stale responses from superseded sessions/requests BEFORE handling 403 or updating state
      if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
        return null;
      }

      if (res.status === 403) {
        const body = (await res.json().catch(() => ({}))) as {
          code?: string;
          message?: string;
        };
        if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
          return null;
        }
        if (body.code === "ACCOUNT_DISABLED") {
          const supabase = getSupabaseBrowserClient();
          await supabase.auth.signOut().catch(() => {});
          if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
            return null;
          }
          setProjects([]);
          setAccount(null);
          setQuota({ usedToday: 0, dailyLimit: 20, remaining: 20 });
          setDisabledMessage(
            body.message || "该账号已被管理员停用，无法继续使用受保护功能。"
          );
          throw new Error("ACCOUNT_DISABLED");
        }
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
          return null;
        }
        throw new Error(body.message || "读取项目列表失败");
      }

      const data = (await res.json()) as {
        projects: ProjectListItem[];
        quota: QuotaStatus;
        account?: CurrentAccountInfo;
      };
      if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
        return null;
      }

      setProjects(data.projects);
      setQuota(data.quota);
      if (data.account) {
        setAccount(data.account);
      }
      return { projects: data.projects, account: data.account ?? null };
    } catch (err) {
      if (epoch !== sessionEpochRef.current || seq !== projectsListSeqRef.current) {
        return null;
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        return null;
      }
      throw err;
    } finally {
      if (projectsListController.current === controller) {
        projectsListController.current = null;
      }
    }
  }, []);

  const resetLocalWorkspaceState = useCallback(() => {
    sessionEpochRef.current += 1;
    projectsListController.current?.abort();
    projectsListController.current = null;
    projectLoadController.current?.abort();
    projectLoadController.current = null;
    projectDetails.current.clear();
    projectsListSeqRef.current += 1;
    loadSeqRef.current += 1;
    inspectSeqRef.current += 1;
    activeProjectIdRef.current = null;
    setProjects([]);
    setAccount(null);
    setQuota({ usedToday: 0, dailyLimit: 20, remaining: 20 });
    setDisabledMessage(null);
    setRestoringProjects(new Set());
    setIsGenerating(false);
    setSelectedProjectId(null);
    setActiveProject(null);
    setCurrentVersion(null);
    setInspectedVersion(null);
    setVersions([]);
    setMessages([]);
    setLatestRun(null);
    setActiveRun(null);
    setSaveStatus("idle");
    setPreviewStatus("loading");
    setPreviewError(null);
    setProjectLoadError(false);
    setPendingRepairPrompt(null);
    setDraftRequest((c) => c + 1);
  }, []);

  const initializeSessionAndLoad = useCallback(
    async (allowAnonymousAutoSignIn: boolean) => {
      const epoch = sessionEpochRef.current;
      setAuthError(null);
      setDisabledMessage(null);
      setProjectsLoading(true);
      try {
        const supabase = getSupabaseBrowserClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (epoch !== sessionEpochRef.current) return;

        if (!session) {
          if (!allowAnonymousAutoSignIn) {
            setSignedOutMode(true);
            setAuthReady(false);
            setProjectsLoading(false);
            return;
          }
          const { error: signInErr } = await supabase.auth.signInAnonymously();
          if (epoch !== sessionEpochRef.current) return;
          if (signInErr) {
            throw new Error(
              `访客身份建立失败（请确认 Supabase Anonymous Auth 已开启）：${signInErr.message}`
            );
          }
        }

        setSignedOutMode(false);
        const listResult = await refreshProjectsList(epoch);
        if (!listResult || epoch !== sessionEpochRef.current) {
          return;
        }
        const { projects: list, account: loadedAccount } = listResult;
        setAuthReady(true);

        // If returning from guest email upgrade verification, prompt user to set password
        try {
          const url = new URL(window.location.href);
          if (
            url.searchParams.get("upgrade") === "set-password" &&
            loadedAccount &&
            !loadedAccount.isAnonymous
          ) {
            setAccountDialogMode("set-password");
            setAccountDialogOpen(true);
            url.searchParams.delete("upgrade");
            window.history.replaceState({}, "", `${url.pathname}${url.search}`);
          }
        } catch {
          // Ignore URL parse issues
        }

        let savedId: string | null = null;
        try {
          savedId = window.localStorage.getItem(LAST_PROJECT_STORAGE_KEY);
        } catch {
          savedId = null;
        }

        const targetId =
          (savedId && list.some((p) => p.id === savedId) ? savedId : null) ??
          list[0]?.id ??
          null;

        if (targetId && epoch === sessionEpochRef.current) {
          await loadProjectDetail(targetId, true);
        }
      } catch (err) {
        if (epoch !== sessionEpochRef.current) return;
        if (err instanceof Error && err.message === "ACCOUNT_DISABLED") {
          return;
        }
        setAuthError(
          err instanceof Error ? err.message : "初始化工作台会话失败"
        );
      } finally {
        if (epoch === sessionEpochRef.current) {
          setProjectsLoading(false);
        }
      }
    },
    [loadProjectDetail, refreshProjectsList]
  );

  // Initialize Supabase session (email or anonymous guest) & restore project on mount
  useEffect(() => {
    let wasSignedOut = false;
    let forceLoginEntry = false;
    try {
      wasSignedOut = window.sessionStorage.getItem(SIGNED_OUT_STORAGE_KEY) === "1";
      const url = new URL(window.location.href);
      if (url.searchParams.get("auth") === "login") {
        forceLoginEntry = true;
        url.searchParams.delete("auth");
        window.history.replaceState({}, "", `${url.pathname}${url.search}`);
      }
    } catch {
      wasSignedOut = false;
    }
    if (forceLoginEntry) {
      setAccountDialogMode("login");
      setAccountDialogOpen(true);
    }
    void initializeSessionAndLoad(!wasSignedOut && !forceLoginEntry);
  }, [initializeSessionAndLoad]);

  const handleOpenAccount = (mode: AccountDialogMode) => {
    setAccountDialogMode(mode);
    setAccountDialogOpen(true);
  };

  const handleAuthChanged = useCallback(async () => {
    try {
      window.sessionStorage.removeItem(SIGNED_OUT_STORAGE_KEY);
      window.localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
    } catch {
      // ignore
    }
    resetLocalWorkspaceState();
    await initializeSessionAndLoad(true);
  }, [initializeSessionAndLoad, resetLocalWorkspaceState]);

  const handleSignOut = useCallback(async () => {
    try {
      window.sessionStorage.setItem(SIGNED_OUT_STORAGE_KEY, "1");
      window.localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
    } catch {
      // ignore
    }
    // Immediately invalidate in-flight requests and clear stale account/project state before signOut completes
    resetLocalWorkspaceState();
    setAuthReady(false);
    setSignedOutMode(true);
    const supabase = getSupabaseBrowserClient();
    await supabase.auth.signOut().catch(() => {});
  }, [resetLocalWorkspaceState]);

  const handleContinueAsGuest = async () => {
    try {
      window.sessionStorage.removeItem(SIGNED_OUT_STORAGE_KEY);
      window.localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
    } catch {
      // ignore
    }
    resetLocalWorkspaceState();
    await initializeSessionAndLoad(true);
  };

  const handleSelectProject = async (projectId: string) => {
    if (projectId === activeProjectIdRef.current && !projectLoadError) {
      setMobilePane("chat");
      return;
    }
    inspectSeqRef.current += 1;
    setInspectedVersion(null);
    setPendingRepairPrompt(null);
    setMobilePane("chat");
    await loadProjectDetail(projectId, true);
  };

  const handleCreateNewDraft = () => {
    setDraftRequest((current) => current + 1);
    projectLoadController.current?.abort();
    loadSeqRef.current += 1;
    setProjectLoadError(false);
    inspectSeqRef.current += 1;
    activeProjectIdRef.current = null;
    setSelectedProjectId(null);
    setPendingRepairPrompt(null);
    setActiveProject(null);
    setCurrentVersion(null);
    setInspectedVersion(null);
    setVersions([]);
    setMessages([]);
    setLatestRun(null);
    setActiveRun(null);
    setSaveStatus("idle");
    setPreviewStatus("loading");
    setPreviewError(null);
    try {
      window.localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
    } catch {
      // ignore
    }
    setMobilePane("chat");
  };

  const handleEnsureProject = useCallback(
    async (firstPrompt: string) => {
      const epoch = sessionEpochRef.current;
      const selection = loadSeqRef.current;
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: firstPrompt }),
      });
      if (epoch !== sessionEpochRef.current) {
        throw new Error("账号已切换，已取消当前项目操作。");
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message || "创建项目失败");
      }
      const data = (await res.json()) as {
        project: ProjectRecord;
        version: VersionRecord;
        quota: QuotaStatus;
      };
      if (epoch !== sessionEpochRef.current) {
        throw new Error("账号已切换，已取消当前项目操作。");
      }
      const projectItem: ProjectListItem = {
        ...data.project,
        version_count: data.version.version_number,
        latest_summary: data.version.summary,
      };
      setProjects((current) => [
        projectItem,
        ...current.filter((project) => project.id !== projectItem.id),
      ]);
      void refreshProjectsList(epoch).catch(() => {});
      if (selection !== loadSeqRef.current) {
        throw new Error("已切换项目。新建的项目已保存在项目列表中。");
      }

      loadSeqRef.current += 1;
      inspectSeqRef.current += 1;
      activeProjectIdRef.current = data.project.id;
      setSelectedProjectId(data.project.id);
      setActiveProject(data.project);
      setCurrentVersion(data.version);
      setInspectedVersion(null);
      setVersions([
        {
          id: data.version.id,
          project_id: data.version.project_id,
          version_number: data.version.version_number,
          summary: data.version.summary,
          parent_version_id: data.version.parent_version_id,
          restored_from_version_id: data.version.restored_from_version_id,
          run_id: data.version.run_id,
          created_at: data.version.created_at,
        },
      ]);
      setQuota(data.quota);
      try {
        window.localStorage.setItem(LAST_PROJECT_STORAGE_KEY, data.project.id);
      } catch {
        // ignore
      }
      return {
        projectId: data.project.id,
        baseVersionId: data.version.id,
      };
    },
    [refreshProjectsList]
  );

  const handleChatSaveStatusChange = (status: SaveStatus) => {
    if (selectedProjectId === (activeProject?.id ?? null)) {
      setSaveStatus(status);
      if (status === "saving" && selectedProjectId) {
        projectDetails.current.delete(selectedProjectId);
        if (projectLoadController.current) {
          projectLoadController.current.abort();
          loadSeqRef.current += 1;
        }
      }
    }
  };

  const handleVersionSaved = useCallback(
    (payload: {
      projectId: string;
      versionId: string;
      versionNumber: number;
      summary: string;
      files: ProjectFiles;
    }) => {
      if (activeProjectIdRef.current !== payload.projectId) {
        return;
      }
      inspectSeqRef.current += 1;
      setInspectedVersion(null);
      setCurrentVersion((prev) => ({
        id: payload.versionId,
        project_id: payload.projectId,
        version_number: payload.versionNumber,
        files: payload.files,
        summary: payload.summary,
        parent_version_id: prev?.id ?? null,
        restored_from_version_id: null,
        run_id: null,
        created_at: new Date().toISOString(),
      }));
      setPreviewStatus("loading");
      setPreviewError(null);
      setWorkspaceTab("preview");
    },
    []
  );

  const handleRunFinished = useCallback(
    async (payload: {
      projectId: string;
      status: string;
      savedVersionId?: string | null;
      quota?: QuotaStatus;
    }) => {
      const epoch = sessionEpochRef.current;
      if (payload.quota) {
        setQuota(payload.quota);
      }
      projectDetails.current.delete(payload.projectId);
      await Promise.all([
        refreshProjectsList(epoch).catch(() => {}),
        activeProjectIdRef.current === payload.projectId &&
        epoch === sessionEpochRef.current
          ? loadProjectDetail(payload.projectId, true)
          : undefined,
      ]);
    },
    [loadProjectDetail, refreshProjectsList]
  );

  const handleInspectVersion = async (versionId: string) => {
    if (!activeProject || activeProject.id !== activeProjectIdRef.current) return;
    const epoch = sessionEpochRef.current;
    const targetProjectId = activeProject.id;
    const inspectSeq = ++inspectSeqRef.current;

    const res = await fetch(
      `/api/projects/${targetProjectId}/versions/${versionId}`,
      { cache: "no-store" }
    );
    if (!res.ok) return;
    const data = (await res.json()) as { version: VersionRecord };

    // Discard stale inspect response if the user switched accounts, switched projects, cleared inspect, or requested another version
    if (
      epoch !== sessionEpochRef.current ||
      activeProjectIdRef.current !== targetProjectId ||
      inspectSeqRef.current !== inspectSeq
    ) {
      return;
    }

    setInspectedVersion(data.version);
    setWorkspaceTab("preview");
  };

  const handleRestoreVersion = async (targetVersionId: string) => {
    if (
      !activeProject ||
      activeProject.id !== activeProjectIdRef.current ||
      isGenerating ||
      restoringProjects.has(activeProject.id)
    ) {
      return;
    }
    const epoch = sessionEpochRef.current;
    const targetProjectId = activeProject.id;
    inspectSeqRef.current += 1;
    setRestoringProjects((current) => new Set(current).add(targetProjectId));

    try {
      const res = await fetch(`/api/projects/${targetProjectId}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetVersionId }),
      });
      if (epoch !== sessionEpochRef.current) {
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message || "版本恢复失败");
      }
      const data = (await res.json()) as {
        project: ProjectRecord;
        version: VersionRecord;
      };
      if (epoch !== sessionEpochRef.current) {
        return;
      }

      projectDetails.current.delete(targetProjectId);
      const listRefresh = refreshProjectsList(epoch).catch(() => {
        // The committed snapshot is available on the next successful reload.
      });
      if (
        epoch === sessionEpochRef.current &&
        activeProjectIdRef.current === targetProjectId
      ) {
        inspectSeqRef.current += 1;
        setInspectedVersion(null);
        setActiveProject(data.project);
        setCurrentVersion(data.version);
        setSaveStatus("saved");
        setWorkspaceTab("preview");
        await loadProjectDetail(targetProjectId);
      }
      await listRefresh;
    } catch (err) {
      if (
        epoch === sessionEpochRef.current &&
        activeProjectIdRef.current === targetProjectId
      ) {
        setPreviewError(err instanceof Error ? err.message : "版本恢复失败");
      }
    } finally {
      if (epoch === sessionEpochRef.current) {
        setRestoringProjects((current) => {
          const remaining = new Set(current);
          remaining.delete(targetProjectId);
          return remaining;
        });
      }
    }
  };

  const renderSaveBadge = () => {
    switch (saveStatus) {
      case "saving":
        return (
          <Badge variant="default" data-testid="save-status-badge">
            <Loader2 className="h-3 w-3 animate-spin" />
            保存中
          </Badge>
        );
      case "saved":
        return (
          <Badge variant="success" data-testid="save-status-badge">
            <CheckCircle2 className="h-3 w-3" />
            代码已保存
            {currentVersion ? ` · v${currentVersion.version_number}` : ""}
          </Badge>
        );
      case "failed":
        return (
          <Badge variant="destructive" data-testid="save-status-badge">
            <AlertTriangle className="h-3 w-3" />
            保存失败
          </Badge>
        );
      case "incomplete":
        return (
          <Badge variant="warning" data-testid="save-status-badge">
            <AlertTriangle className="h-3 w-3" />
            未完成（保留旧版）
          </Badge>
        );
      case "interrupted":
        return (
          <Badge variant="warning" data-testid="save-status-badge">
            <AlertTriangle className="h-3 w-3" />
            已中断（保留旧版）
          </Badge>
        );
      default:
        return (
          <Badge variant="secondary" data-testid="save-status-badge">
            待创建版本
          </Badge>
        );
    }
  };

  const renderPreviewBadge = () => {
    if (!currentVersion) {
      return (
        <Badge variant="secondary" data-testid="preview-status-badge">
          预览待命
        </Badge>
      );
    }
    switch (previewStatus) {
      case "ready":
        return (
          <Badge variant="success" data-testid="preview-status-badge">
            <CheckCircle2 className="h-3 w-3" />
            预览已就绪
          </Badge>
        );
      case "error":
        return (
          <Badge variant="destructive" data-testid="preview-status-badge">
            <AlertTriangle className="h-3 w-3" />
            预览编译失败
          </Badge>
        );
      case "unreachable":
        return (
          <Badge variant="warning" data-testid="preview-status-badge">
            <WifiOff className="h-3 w-3" />
            预览资源不可达
          </Badge>
        );
      default:
        return (
          <Badge variant="secondary" data-testid="preview-status-badge">
            <Loader2 className="h-3 w-3 animate-spin" />
            预览编译中
          </Badge>
        );
    }
  };

  if (disabledMessage) {
    return (
      <main
        className="flex h-screen items-center justify-center bg-[#090c12] p-6"
        data-testid="account-disabled-screen"
      >
        <div className="max-w-md rounded-2xl border border-red-500/35 bg-[#101622] p-6 text-center space-y-4">
          <Ban className="mx-auto h-9 w-9 text-red-400" />
          <h1 className="text-base font-semibold text-white">账号已被停用</h1>
          <p className="text-xs leading-relaxed text-slate-300">{disabledMessage}</p>
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => {
                setDisabledMessage(null);
                setSignedOutMode(true);
                handleOpenAccount("login");
              }}
            >
              切换其他账号登录
            </Button>
            <Button variant="outline" onClick={() => void handleContinueAsGuest()}>
              以新访客继续试用
            </Button>
          </div>
        </div>
      </main>
    );
  }

  if (signedOutMode) {
    return (
      <main
        className="flex h-screen items-center justify-center bg-[#090c12] p-6"
        data-testid="signed-out-screen"
      >
        <div className="max-w-md w-full rounded-2xl border border-[#222d42] bg-[#101622] p-6 text-center space-y-4 shadow-xl">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
            <Sparkles className="h-5 w-5" />
          </div>
          <h1 className="text-base font-semibold text-white">已退出账号登录</h1>
          <p className="text-xs leading-relaxed text-slate-400">
            你可以重新登录邮箱账号恢复云端项目，或者开启新的免注册访客试用会话。
          </p>
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => handleOpenAccount("login")}
              data-testid="signed-out-login-btn"
            >
              <LogIn className="h-4 w-4" />
              登录 / 注册邮箱账号
            </Button>
            <Button
              variant="outline"
              onClick={() => void handleContinueAsGuest()}
              data-testid="signed-out-guest-btn"
            >
              以访客身份继续试用
            </Button>
          </div>
        </div>
        <AccountDialog
          open={accountDialogOpen}
          initialMode={accountDialogMode}
          account={account}
          onClose={() => setAccountDialogOpen(false)}
          onAuthChanged={handleAuthChanged}
          onSignOut={handleSignOut}
        />
      </main>
    );
  }

  if (authError) {
    return (
      <main className="flex h-screen items-center justify-center bg-[#090c12] p-6">
        <div className="max-w-md rounded-2xl border border-red-500/35 bg-[#101622] p-6 text-center space-y-3">
          <AlertTriangle className="mx-auto h-8 w-8 text-red-400" />
          <h1 className="text-base font-semibold text-white">工作台初始化失败</h1>
          <p className="text-xs leading-relaxed text-slate-300">{authError}</p>
          <div className="flex flex-col gap-2 pt-1">
            <Button
              onClick={() => {
                setAuthError(null);
                setSignedOutMode(true);
                handleOpenAccount("login");
              }}
            >
              改用邮箱账号登录
            </Button>
            <Button variant="outline" onClick={() => window.location.reload()}>
              刷新重试
            </Button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090c12] text-slate-100">
      {/* Top status bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[#1e2738] bg-[#0b0f17] px-3.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-600/20 border border-indigo-500/35 text-indigo-300 lg:hidden">
            <Sparkles className="h-4 w-4" />
          </div>
          <span className="truncate text-sm font-semibold text-slate-100">
            {projects.find((project) => project.id === selectedProjectId)?.name ||
              activeProject?.name || "Atoms Demo 工作台"}
          </span>
          {!authReady && (
            <span className="text-xs text-slate-400">正在建立访客会话…</span>
          )}
        </div>

        {/* Separate Save Status, Preview Status badges & Account Entry */}
        <div className="flex items-center gap-2 shrink-0">
          {switchingProject ? (
            <Badge variant="secondary">
              {showProjectLoading ? "正在切换" : "切换失败"}
            </Badge>
          ) : (
            <>
              {renderSaveBadge()}
              {renderPreviewBadge()}
            </>
          )}

          {account?.role === "admin" && (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="hidden sm:inline-flex h-7 px-2.5 text-xs"
              data-testid="header-admin-link"
            >
              <Link href="/admin">
                <Shield className="h-3.5 w-3.5 text-indigo-400" />
                管理后台
              </Link>
            </Button>
          )}

          {authReady && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              data-testid="account-trigger-btn"
              onClick={() =>
                handleOpenAccount(
                  account && !account.isAnonymous ? "profile" : "login"
                )
              }
            >
              {account && !account.isAnonymous ? (
                <>
                  <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="max-w-[140px] truncate">{account.email}</span>
                </>
              ) : (
                <>
                  <User className="h-3.5 w-3.5 text-slate-300" />
                  <span>访客 · 登录/升级</span>
                </>
              )}
            </Button>
          )}
        </div>
      </header>

      {/* Narrow screen tab switcher */}
      <div className="flex items-center gap-1 border-b border-[#1e2738] bg-[#0d121c] px-2 py-1.5 lg:hidden">
        <button
          type="button"
          onClick={() => setMobilePane("projects")}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium cursor-pointer",
            mobilePane === "projects"
              ? "bg-[#1f2a3f] text-white"
              : "text-slate-400"
          )}
        >
          <FolderKanban className="h-3.5 w-3.5" />
          项目 ({projects.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane("chat")}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium cursor-pointer",
            mobilePane === "chat"
              ? "bg-[#1f2a3f] text-white"
              : "text-slate-400"
          )}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          对话
        </button>
        <button
          type="button"
          onClick={() => setMobilePane("workspace")}
          className={cn(
            "flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium cursor-pointer",
            mobilePane === "workspace"
              ? "bg-[#1f2a3f] text-white"
              : "text-slate-400"
          )}
        >
          <MonitorPlay className="h-3.5 w-3.5" />
          预览与版本
        </button>
      </div>

      {/* Main 3-pane desktop layout / tabbed narrow layout */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <ProjectSidebar
          projects={projects}
          activeProjectId={selectedProjectId}
          openingProjectId={showProjectLoading ? selectedProjectId : null}
          collapsed={sidebarCollapsed}
          loading={projectsLoading}
          quota={quota}
          account={account}
          onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
          onSelectProject={handleSelectProject}
          onCreateNew={handleCreateNewDraft}
          onOpenAccount={handleOpenAccount}
          className={cn(
            mobilePane === "projects" ? "flex w-full lg:w-64" : "hidden lg:flex"
          )}
        />

        <div
          className={cn(
            "relative h-full min-h-0",
            mobilePane === "chat" ? "flex w-full lg:w-auto" : "hidden lg:flex"
          )}
        >
          {switchingProject && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0d111a] px-4 text-sm text-slate-300">
              {showProjectLoading ? (
                <div role="status" data-testid="project-loading" className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  正在加载项目…
                </div>
              ) : (
                <>
                  <p role="alert">项目加载失败，请重试。</p>
                  <Button variant="outline" onClick={() => void handleSelectProject(selectedProjectId)}>
                    重试
                  </Button>
                </>
              )}
            </div>
          )}
          <div className={cn("flex min-h-0 w-full", switchingProject && "invisible")} inert={switchingProject}>
            <ChatPanel
              authReady={authReady && selectedProjectId === (activeProject?.id ?? null)}
              projectId={activeProject?.id ?? null}
              projectName={activeProject?.name ?? null}
              draftRequest={draftRequest}
              currentVersionId={currentVersion?.id ?? null}
              persistedMessages={messages}
              latestRun={latestRun}
              activeRun={activeRun}
              pendingRepairPrompt={pendingRepairPrompt}
              onConsumeRepairPrompt={() => setPendingRepairPrompt(null)}
              onEnsureProject={handleEnsureProject}
              onSaveStatusChange={handleChatSaveStatusChange}
              onVersionSaved={handleVersionSaved}
              onRunFinished={handleRunFinished}
              onGeneratingChange={setIsGenerating}
            />
          </div>
        </div>

        <div
          className={cn(
            "flex-1 min-w-0 min-h-0",
            switchingProject && "invisible",
            mobilePane === "workspace" ? "flex" : "hidden lg:flex"
          )}
        >
          <SandpackWorkspace
            projectId={activeProject?.id ?? null}
            currentVersion={currentVersion}
            inspectedVersion={inspectedVersion}
            versions={versions}
            activeTab={workspaceTab}
            isGenerating={isGenerating}
            isRestoring={isRestoring}
            previewStatus={previewStatus}
            previewError={previewError}
            onTabChange={setWorkspaceTab}
            onPreviewStatusChange={(status, errMsg) => {
              setPreviewStatus(status);
              setPreviewError(errMsg);
            }}
            onRequestRepair={(errMsg) => {
              setMobilePane("chat");
              setPendingRepairPrompt({
                id: String(Date.now()),
                error: errMsg,
              });
            }}
            onInspectVersion={handleInspectVersion}
            onClearInspect={() => {
              inspectSeqRef.current += 1;
              setInspectedVersion(null);
            }}
            onRestoreVersion={handleRestoreVersion}
          />
        </div>
      </div>

      <AccountDialog
        open={accountDialogOpen}
        initialMode={accountDialogMode}
        account={account}
        onClose={() => setAccountDialogOpen(false)}
        onAuthChanged={handleAuthChanged}
        onSignOut={handleSignOut}
      />
    </div>
  );
}
