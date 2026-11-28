"use client";

import React from "react";
import {
  FolderKanban,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ShieldAlert,
  Sparkles,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, formatRelativeTime } from "@/lib/utils";
import type { CurrentAccountInfo, ProjectListItem, QuotaStatus } from "@/lib/types";

interface ProjectSidebarProps {
  projects: ProjectListItem[];
  activeProjectId: string | null;
  openingProjectId: string | null;
  collapsed: boolean;
  loading: boolean;
  quota: QuotaStatus;
  account: CurrentAccountInfo | null;
  onToggleCollapse: () => void;
  onSelectProject: (projectId: string) => void;
  onCreateNew: () => void;
  onOpenAccount: (mode: "profile" | "login" | "upgrade") => void;
  className?: string;
}

export function ProjectSidebar({
  projects,
  activeProjectId,
  openingProjectId,
  collapsed,
  loading,
  quota,
  account,
  onToggleCollapse,
  onSelectProject,
  onCreateNew,
  onOpenAccount,
  className,
}: ProjectSidebarProps) {
  if (collapsed) {
    return (
      <aside
        className={cn(
          "flex h-full w-14 shrink-0 flex-col items-center border-r border-[#1e2738] bg-[#0c1018] py-3 gap-3",
          className
        )}
      >
        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleCollapse}
          title="展开项目栏"
          aria-label="展开项目栏"
        >
          <PanelLeftOpen className="h-4 w-4" />
        </Button>
        <Button
          variant="default"
          size="icon"
          onClick={onCreateNew}
          title="新建项目"
          aria-label="新建项目"
        >
          <Plus className="h-4 w-4" />
        </Button>
        <div className="mt-1 flex flex-1 flex-col gap-1.5 overflow-y-auto px-1">
          {projects.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelectProject(p.id)}
              title={p.name}
              aria-busy={p.id === openingProjectId}
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-lg border text-xs font-semibold transition-colors cursor-pointer",
                activeProjectId === p.id
                  ? "border-indigo-500/60 bg-indigo-500/20 text-indigo-200"
                  : "border-transparent bg-[#131926] text-slate-400 hover:border-[#29354d] hover:text-slate-200"
              )}
            >
              {p.id === openingProjectId
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                : p.name.slice(0, 1)}
            </button>
          ))}
        </div>
      </aside>
    );
  }

  return (
    <aside
      className={cn(
        "flex h-full w-64 shrink-0 flex-col border-r border-[#1e2738] bg-[#0c1018]",
        className
      )}
    >
      <div className="flex items-center justify-between border-b border-[#1e2738] px-3.5 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600/20 border border-indigo-500/35 text-indigo-300">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <div className="text-sm font-semibold text-slate-100">Atoms Demo</div>
            <div className="text-[11px] text-slate-400">React 应用工作台</div>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onToggleCollapse}
          title="折叠项目栏"
          aria-label="折叠项目栏"
          className="hidden lg:inline-flex"
        >
          <PanelLeftClose className="h-4 w-4" />
        </Button>
      </div>

      <div className="p-3">
        <Button
          variant="default"
          className="w-full justify-center gap-1.5"
          onClick={onCreateNew}
          data-testid="new-project-btn"
        >
          <Plus className="h-4 w-4" />
          新建项目
        </Button>
      </div>

      <div className="px-3 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-slate-500">
        我的项目 ({projects.length})
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1" data-testid="project-list">
        {loading && projects.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-slate-500">
            正在恢复访客项目…
          </div>
        ) : projects.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#243046] bg-[#101622] px-3 py-5 text-center text-xs text-slate-400">
            <FolderKanban className="mx-auto mb-2 h-5 w-5 text-slate-500" />
            还没有项目，在右侧输入想法即可创建第一个应用。
          </div>
        ) : (
          projects.map((project) => {
            const isActive = project.id === activeProjectId;
            return (
              <button
                key={project.id}
                type="button"
                data-testid={`project-item-${project.id}`}
                onClick={() => onSelectProject(project.id)}
                aria-busy={project.id === openingProjectId}
                className={cn(
                  "group flex w-full flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer",
                  isActive
                    ? "border-indigo-500/50 bg-indigo-500/12 text-white shadow-sm"
                    : "border-transparent bg-transparent text-slate-300 hover:border-[#243046] hover:bg-[#131a27]"
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">
                    {project.name}
                  </span>
                  <span className="shrink-0 rounded bg-[#1a2234] px-1.5 py-0.5 text-[10px] text-slate-400">
                    {project.id === openingProjectId
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      : `v${Math.max(1, project.version_count)}`}
                  </span>
                </div>
                <div className="flex w-full items-center justify-between text-[11px] text-slate-500">
                  <span className="truncate">
                    {project.latest_summary || "初始模板"}
                  </span>
                  <span className="shrink-0 ml-2">
                    {formatRelativeTime(project.updated_at)}
                  </span>
                </div>
              </button>
            );
          })
        )}
      </div>

      <div className="border-t border-[#1e2738] p-3 space-y-2 bg-[#0a0e16]">
        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-400">今日生成额度</span>
          <span
            className={cn(
              "font-mono font-semibold",
              quota.remaining <= 3 ? "text-amber-300" : "text-slate-200"
            )}
            data-testid="quota-indicator"
          >
            剩余 {quota.remaining} / {quota.dailyLimit}
          </span>
        </div>
        {account && !account.isAnonymous ? (
          <div className="rounded-lg border border-emerald-500/25 bg-[#101622] p-2.5 space-y-2 text-[11px]">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0 text-slate-200 font-medium">
                <UserCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="truncate">{account.email}</span>
              </div>
              <Badge variant={account.emailVerified ? "success" : "warning"} className="px-1.5 py-0 text-[10px]">
                {account.emailVerified ? "已验证" : "待验证"}
              </Badge>
            </div>
            <div className="text-slate-400 leading-relaxed">
              正式邮箱账号，刷新或跨浏览器登录后自动恢复全部项目。
            </div>
            <Button
              size="sm"
              variant="outline"
              className="w-full h-7 text-[11px]"
              onClick={() => onOpenAccount("profile")}
              data-testid="sidebar-account-btn"
            >
              账号管理 / 退出
            </Button>
          </div>
        ) : (
          <div className="rounded-lg border border-[#212b3f] bg-[#101622] p-2.5 space-y-2 text-[11px] leading-relaxed text-slate-400">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400/90" />
              <span>
                当前为免注册访客会话，支持同浏览器刷新和重开恢复；清除浏览器数据或更换设备后无法找回原项目。
              </span>
            </div>
            <div className="flex gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="flex-1 h-7 text-[11px]"
                onClick={() => onOpenAccount("upgrade")}
                data-testid="sidebar-upgrade-btn"
              >
                <UserPlus className="h-3 w-3" />
                升级账号
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => onOpenAccount("login")}
                data-testid="sidebar-login-btn"
              >
                登录
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
