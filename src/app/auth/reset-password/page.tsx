"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowLeft, CheckCircle2, KeyRound, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { buildAuthCallbackUrl } from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

function ResetPasswordContent() {
  const router = useRouter();
  const params = useSearchParams();
  const statusParam = params.get("status");
  const errorMessageParam = params.get("message");

  // Never trust URL flags (such as ?verified=1) or ordinary logged-in sessions.
  // Only accept server-verified recovery session state from /api/auth/recovery-status.
  const [hasRecoverySession, setHasRecoverySession] = useState(false);
  const [recoveryEmail, setRecoveryEmail] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    statusParam === "error"
      ? errorMessageParam || "重置链接已失效或已使用，请重新发起密码重置。"
      : null
  );
  const [success, setSuccess] = useState<string | null>(null);

  const [requestEmail, setRequestEmail] = useState("");
  const [requestingReset, setRequestingReset] = useState(false);
  const [requestFeedback, setRequestFeedback] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      if (statusParam === "error") {
        if (!cancelled) {
          setHasRecoverySession(false);
          setCheckingSession(false);
        }
        return;
      }

      try {
        const res = await fetch("/api/auth/recovery-status", {
          cache: "no-store",
        });
        const data = (await res.json().catch(() => ({ valid: false }))) as {
          valid?: boolean;
          reason?: string;
          email?: string | null;
        };
        if (!cancelled) {
          const isValid = Boolean(res.ok && data.valid);
          setHasRecoverySession(isValid);
          setRecoveryEmail(data.email ?? null);
          if (!isValid && data.reason === "expired") {
            setError("密码重置会话已过期，请重新发送密码重置邮件。");
          } else if (!isValid && data.reason === "consumed") {
            setError("该密码重置链接已被使用，请重新发送密码重置邮件。");
          }
        }
      } catch {
        if (!cancelled) {
          setHasRecoverySession(false);
        }
      } finally {
        if (!cancelled) setCheckingSession(false);
      }
    }
    void check();
    return () => {
      cancelled = true;
    };
  }, [statusParam]);

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (newPassword.length < 8) {
      setError("新密码长度至少需要 8 位字符。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("两次输入的密码不一致，请重新核对。");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/complete-recovery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: newPassword }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        message?: string;
      };
      if (!res.ok) {
        if (
          body.code === "RECOVERY_SESSION_REQUIRED" ||
          body.code === "RECOVERY_ALREADY_USED" ||
          body.code === "RECOVERY_EXPIRED"
        ) {
          setHasRecoverySession(false);
        }
        throw new Error(body.message || "重置密码失败，请重试。");
      }
      setHasRecoverySession(false);
      setSuccess("密码重置成功！正在返回工作台…");
      window.setTimeout(() => {
        router.push("/");
      }, 1200);
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRequestNewReset = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = requestEmail.trim();
    if (!trimmed) return;
    setRequestingReset(true);
    setRequestFeedback(null);
    setError(null);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(
        trimmed,
        {
          redirectTo: buildAuthCallbackUrl(
            window.location.origin,
            "/auth/reset-password"
          ),
        }
      );
      if (resetErr) throw resetErr;
      setRequestFeedback("密码重置邮件已重新发送，请前往收件箱查收最新链接。");
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setRequestingReset(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#090c12] p-6 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-[#222d42] bg-[#101622] p-6 shadow-xl space-y-5">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-indigo-500/40 bg-indigo-500/15 text-indigo-300">
            <KeyRound className="h-5 w-5" />
          </div>
          <h1 className="text-lg font-semibold text-white">重置账号密码</h1>
          <p className="text-xs text-slate-400">
            {recoveryEmail
              ? `正在为 ${recoveryEmail} 设置至少 8 位的新登录密码。`
              : "仅支持通过邮箱中的有效密码重置链接进入本页后设置新密码。"}
          </p>
        </div>

        {error && (
          <div
            className="flex items-start gap-2 rounded-xl border border-red-500/35 bg-red-950/30 p-3 text-xs text-red-200"
            data-testid="reset-error-banner"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 p-3 text-xs text-emerald-200"
            data-testid="reset-success-banner"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{success}</span>
          </div>
        )}

        {checkingSession ? (
          <div className="py-6 text-center text-xs text-slate-400">
            正在校验重置链接状态…
          </div>
        ) : hasRecoverySession && statusParam !== "error" ? (
          <form onSubmit={handleUpdatePassword} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="new-password">
                新密码（至少 8 位）
              </label>
              <input
                id="new-password"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="输入新密码"
                data-testid="reset-new-password"
                className="w-full rounded-lg border border-[#263147] bg-[#0c111b] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="confirm-password">
                确认新密码
              </label>
              <input
                id="confirm-password"
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入新密码"
                data-testid="reset-confirm-password"
                className="w-full rounded-lg border border-[#263147] bg-[#0c111b] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={submitting}
              data-testid="reset-submit-btn"
            >
              {submitting ? "保存中…" : "确认设置新密码"}
            </Button>
          </form>
        ) : (
          <form
            onSubmit={handleRequestNewReset}
            className="space-y-3"
            data-testid="reset-no-session-form"
          >
            <p className="text-xs text-slate-400">
              当前没有有效的密码重置会话（链接可能已过期、已被使用，或未通过重置邮件进入）。如需修改当前已登录账号的密码，请在工作台账号面板操作；若忘记密码，请重新发送密码重置邮件：
            </p>
            <input
              type="email"
              required
              value={requestEmail}
              onChange={(e) => setRequestEmail(e.target.value)}
              placeholder="输入注册邮箱地址"
              data-testid="reset-request-email"
              className="w-full rounded-lg border border-[#263147] bg-[#0c111b] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
            />
            <Button
              type="submit"
              className="w-full"
              disabled={requestingReset}
              data-testid="reset-request-btn"
            >
              <Mail className="h-4 w-4" />
              {requestingReset ? "发送中…" : "重新发送密码重置邮件"}
            </Button>
            {requestFeedback && (
              <p className="text-xs text-emerald-300">{requestFeedback}</p>
            )}
          </form>
        )}

        <Button asChild variant="outline" className="w-full">
          <Link href="/">
            <ArrowLeft className="h-4 w-4" />
            返回工作台
          </Link>
        </Button>
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#090c12] text-sm text-slate-400">
          正在加载密码重置页面…
        </main>
      }
    >
      <ResetPasswordContent />
    </Suspense>
  );
}
