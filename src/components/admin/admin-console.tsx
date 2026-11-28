"use client";

import React, { useCallback, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  ClipboardList,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AdminAuditLogRecord, UserProfileRecord } from "@/lib/types";

interface AdminConsoleProps {
  adminEmail: string;
  initialUsers: UserProfileRecord[];
  initialTotal: number;
  initialPageSize: number;
  initialLogs: AdminAuditLogRecord[];
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatAuditAction(action: AdminAuditLogRecord["action"]): string {
  switch (action) {
    case "disable_user":
      return "停用账号";
    case "restore_user":
      return "恢复账号";
    case "bootstrap_admin":
      return "初始化管理员";
  }
}

export function AdminConsole({
  adminEmail,
  initialUsers,
  initialTotal,
  initialPageSize,
  initialLogs,
}: AdminConsoleProps) {
  const [users, setUsers] = useState<UserProfileRecord[]>(initialUsers);
  const [total, setTotal] = useState(initialTotal);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(initialPageSize);
  const [totalPages, setTotalPages] = useState(
    Math.max(1, Math.ceil(initialTotal / initialPageSize))
  );
  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [logs, setLogs] = useState<AdminAuditLogRecord[]>(initialLogs);
  const [loading, setLoading] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(
    null
  );

  const fetchUsers = useCallback(
    async (targetPage: number, query: string) => {
      setLoading(true);
      try {
        const sp = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(pageSize),
        });
        if (query.trim()) {
          sp.set("q", query.trim());
        }
        const res = await fetch(`/api/admin/users?${sp.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          throw new Error(body.message || "读取用户列表失败");
        }
        const data = (await res.json()) as {
          users: UserProfileRecord[];
          total: number;
          page: number;
          totalPages: number;
        };
        setUsers(data.users);
        setTotal(data.total);
        setPage(data.page);
        setTotalPages(data.totalPages);
      } catch (err) {
        setFeedback({
          type: "err",
          text: err instanceof Error ? err.message : "读取用户列表失败",
        });
      } finally {
        setLoading(false);
      }
    },
    [pageSize]
  );

  const fetchLogs = useCallback(async () => {
    const res = await fetch("/api/admin/audit-logs?page=1&pageSize=20", {
      cache: "no-store",
    });
    if (!res.ok) return;
    const data = (await res.json()) as { logs: AdminAuditLogRecord[] };
    setLogs(data.logs);
  }, []);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedQuery(searchInput.trim());
    await fetchUsers(1, searchInput.trim());
  };

  const handleResetSearch = async () => {
    setSearchInput("");
    setAppliedQuery("");
    await fetchUsers(1, "");
  };

  const handleStatusAction = async (
    targetUser: UserProfileRecord,
    action: "disable" | "restore"
  ) => {
    setBusyUserId(targetUser.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/users/${targetUser.id}/status`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          reason: action === "disable" ? "管理员后台停用" : "管理员后台恢复",
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
        user?: UserProfileRecord;
      };
      if (!res.ok) {
        throw new Error(body.message || "操作失败");
      }

      setFeedback({
        type: "ok",
        text:
          action === "disable"
            ? `已停用账号 ${targetUser.email || targetUser.id}`
            : `已恢复账号 ${targetUser.email || targetUser.id}`,
      });
      await Promise.all([fetchUsers(page, appliedQuery), fetchLogs()]);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "操作失败",
      });
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div
      className="min-h-screen overflow-y-auto bg-[#090c12] text-slate-100"
      data-testid="admin-console"
    >
      <header className="sticky top-0 z-10 border-b border-[#1e2738] bg-[#0b0f17]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
              <Shield className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-sm font-semibold text-white">
                Atoms Demo 管理员后台
              </h1>
              <p className="text-[11px] text-slate-400">
                当前管理员：{adminEmail}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void Promise.all([fetchUsers(page, appliedQuery), fetchLogs()])}
              disabled={loading}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新
            </Button>
            <Button asChild variant="secondary" size="sm">
              <Link href="/">
                <ArrowLeft className="h-3.5 w-3.5" />
                返回工作台
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-6 px-4 py-6">
        {feedback && (
          <div
            data-testid="admin-feedback-banner"
            className={`rounded-xl border px-4 py-3 text-xs ${
              feedback.type === "ok"
                ? "border-emerald-500/35 bg-emerald-950/30 text-emerald-200"
                : "border-red-500/35 bg-red-950/30 text-red-200"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {/* Users Management Card */}
        <section className="rounded-2xl border border-[#1f293d] bg-[#0e1420] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-indigo-400" />
              <h2 className="text-sm font-semibold text-white">
                用户账号管理（共 {total} 个账号）
              </h2>
            </div>

            <form onSubmit={handleSearch} className="flex items-center gap-2">
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="按邮箱搜索…"
                data-testid="admin-search-input"
                className="w-56 rounded-lg border border-[#263147] bg-[#0a0f18] px-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
              <Button type="submit" size="sm" data-testid="admin-search-btn">
                <Search className="h-3.5 w-3.5" />
                搜索
              </Button>
              {appliedQuery && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void handleResetSearch()}
                >
                  清除
                </Button>
              )}
            </form>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[#1e2738]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1e2738] bg-[#0b1019] text-slate-400">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">邮箱 / 身份</th>
                  <th className="px-3.5 py-2.5 font-medium">邮箱验证</th>
                  <th className="px-3.5 py-2.5 font-medium">注册时间</th>
                  <th className="px-3.5 py-2.5 font-medium">角色</th>
                  <th className="px-3.5 py-2.5 font-medium">启用状态</th>
                  <th className="px-3.5 py-2.5 font-medium text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2233]">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                      未找到匹配的用户账号。
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr
                      key={u.id}
                      data-testid={`admin-user-row-${u.id}`}
                      className="hover:bg-[#131b2b]/60"
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="font-medium text-slate-100">
                          {u.email || "匿名访客"}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {u.id}
                        </div>
                      </td>
                      <td className="px-3.5 py-2.5">
                        {u.is_anonymous ? (
                          <Badge variant="secondary">访客</Badge>
                        ) : u.email_confirmed_at ? (
                          <Badge variant="success">已验证</Badge>
                        ) : (
                          <Badge variant="warning">未验证</Badge>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-300">
                        {formatDateTime(u.created_at)}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <Badge variant={u.role === "admin" ? "default" : "outline"}>
                          {u.role === "admin" ? "管理员" : "普通用户"}
                        </Badge>
                      </td>
                      <td className="px-3.5 py-2.5">
                        {u.status === "active" ? (
                          <Badge variant="success" data-testid={`user-status-${u.id}`}>
                            <CheckCircle2 className="h-3 w-3" />
                            启用中
                          </Badge>
                        ) : (
                          <Badge variant="destructive" data-testid={`user-status-${u.id}`}>
                            <Ban className="h-3 w-3" />
                            已停用
                          </Badge>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-right">
                        {u.role === "admin" ? (
                          <span className="text-[11px] text-slate-500">
                            管理员受保护
                          </span>
                        ) : u.status === "active" ? (
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={busyUserId === u.id}
                            onClick={() => void handleStatusAction(u, "disable")}
                            data-testid={`disable-user-${u.id}`}
                          >
                            <Ban className="h-3.5 w-3.5" />
                            停用
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busyUserId === u.id}
                            onClick={() => void handleStatusAction(u, "restore")}
                            data-testid={`restore-user-${u.id}`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            恢复
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>
              第 {page} / {totalPages} 页 · 每页 {pageSize} 条
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1 || loading}
                onClick={() => void fetchUsers(page - 1, appliedQuery)}
                data-testid="admin-prev-page"
              >
                上一页
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= totalPages || loading}
                onClick={() => void fetchUsers(page + 1, appliedQuery)}
                data-testid="admin-next-page"
              >
                下一页
              </Button>
            </div>
          </div>
        </section>

        {/* Audit Logs Card */}
        <section className="rounded-2xl border border-[#1f293d] bg-[#0e1420] p-5 space-y-4">
          <div className="flex items-center gap-2">
            <ClipboardList className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">管理操作审计记录</h2>
          </div>

          <div
            className="overflow-x-auto rounded-xl border border-[#1e2738]"
            data-testid="admin-audit-table"
          >
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#1e2738] bg-[#0b1019] text-slate-400">
                <tr>
                  <th className="px-3.5 py-2.5 font-medium">时间</th>
                  <th className="px-3.5 py-2.5 font-medium">操作者</th>
                  <th className="px-3.5 py-2.5 font-medium">动作</th>
                  <th className="px-3.5 py-2.5 font-medium">目标账号</th>
                  <th className="px-3.5 py-2.5 font-medium">说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1a2233]">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      暂无管理审计记录。
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id} data-testid={`audit-row-${log.action}`}>
                      <td className="px-3.5 py-2.5 text-slate-400">
                        {formatDateTime(log.created_at)}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-200">
                        {log.actor_email || log.actor_id || "系统"}
                      </td>
                      <td className="px-3.5 py-2.5">
                        <Badge
                          variant={
                            log.action === "disable_user"
                              ? "destructive"
                              : log.action === "restore_user"
                                ? "success"
                                : "default"
                          }
                        >
                          {formatAuditAction(log.action)}
                        </Badge>
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-200">
                        {log.target_email || log.target_user_id}
                      </td>
                      <td className="px-3.5 py-2.5 text-slate-400">
                        {log.reason || "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}
