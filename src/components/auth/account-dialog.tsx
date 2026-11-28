"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  LogIn,
  LogOut,
  Mail,
  Shield,
  UserCheck,
  UserPlus,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { buildAuthCallbackUrl } from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";
import type { CurrentAccountInfo } from "@/lib/types";

export type AccountDialogMode =
  | "profile"
  | "login"
  | "register"
  | "upgrade"
  | "forgot"
  | "set-password";

interface AccountDialogProps {
  open: boolean;
  initialMode: AccountDialogMode;
  account: CurrentAccountInfo | null;
  onClose: () => void;
  onAuthChanged: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function AccountDialog({
  open,
  initialMode,
  account,
  onClose,
  onAuthChanged,
  onSignOut,
}: AccountDialogProps) {
  const [mode, setMode] = useState<AccountDialogMode>(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingResendEmail, setPendingResendEmail] = useState<string | null>(null);
  const [pendingResendType, setPendingResendType] = useState<"signup" | "email_change">("signup");

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setError(null);
      setNotice(null);
      setPassword("");
      setConfirmPassword("");
      if (account?.pendingEmail) {
        setPendingResendEmail(account.pendingEmail);
        setPendingResendType("email_change");
      }
    }
  }, [open, initialMode, account?.pendingEmail]);

  if (!open) return null;

  const isGuest = !account || account.isAnonymous;

  const switchMode = (next: AccountDialogMode) => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) return;

    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: signInErr } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      });
      if (signInErr) {
        const lower = `${signInErr.code ?? ""} ${signInErr.message ?? ""}`.toLowerCase();
        if (lower.includes("email_not_confirmed") || lower.includes("email not confirmed")) {
          setPendingResendEmail(trimmedEmail);
          setPendingResendType("signup");
        }
        throw signInErr;
      }

      // Immediately verify server-side disabled status before accepting session
      const meRes = await fetch("/api/auth/me", { cache: "no-store" });
      if (meRes.status === 403) {
        const body = (await meRes.json().catch(() => ({}))) as { message?: string };
        await supabase.auth.signOut();
        throw new Error(body.message || "该账号已被管理员停用。");
      }

      // Close login modal immediately once authenticated so workbench transition never leaves a stale modal overlay
      onClose();
      await onAuthChanged();
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;
    if (password.length < 8) {
      setError("密码长度至少需要 8 位字符。");
      return;
    }

    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error: signUpErr } = await supabase.auth.signUp({
        email: trimmedEmail,
        password,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(window.location.origin, "/"),
        },
      });
      if (signUpErr) {
        throw signUpErr;
      }

      // Supabase returns empty identities array when email is already registered (anti-enumeration mode)
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        setError("该邮箱已注册账号，请直接切换至「登录」使用已有账号。");
        return;
      }

      setPendingResendEmail(trimmedEmail);
      setPendingResendType("signup");
      setNotice(
        "注册成功！验证邮件已发送至你的邮箱，请点击邮件中的验证链接完成激活后再登录。"
      );
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const handleUpgradeGuest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;

    setLoading(true);
    try {
      // 1. Server-side check to prevent attempting to bind an already-registered email
      const checkRes = await fetch("/api/auth/check-upgrade-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail }),
      });
      if (!checkRes.ok) {
        const body = (await checkRes.json().catch(() => ({}))) as {
          code?: string;
          message?: string;
        };
        setError(body.message || formatAuthErrorZh(body.code));
        return;
      }

      // 2. Bind new email in-place to current anonymous user UID
      const supabase = getSupabaseBrowserClient();
      const { error: updateErr } = await supabase.auth.updateUser(
        { email: trimmedEmail },
        {
          emailRedirectTo: buildAuthCallbackUrl(
            window.location.origin,
            "/?upgrade=set-password"
          ),
        }
      );
      if (updateErr) {
        throw updateErr;
      }

      setPendingResendEmail(trimmedEmail);
      setPendingResendType("email_change");
      setNotice(
        `验证邮件已发送至 ${trimmedEmail}。点击邮件中的验证链接后即可设置登录密码，你的用户 ID 及当前所有项目、对话与版本将完整保留。`
      );
      await onAuthChanged();
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password.length < 8) {
      setError("密码长度至少需要 8 位字符。");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致，请核对后重试。");
      return;
    }

    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: pwdErr } = await supabase.auth.updateUser({
        password,
      });
      if (pwdErr) throw pwdErr;

      setNotice("登录密码已设置完成！你现在可以在任意浏览器使用该邮箱与密码登录并访问原有项目。");
      await onAuthChanged();
      setMode("profile");
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;

    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(
        trimmedEmail,
        {
          redirectTo: buildAuthCallbackUrl(
            window.location.origin,
            "/auth/reset-password"
          ),
        }
      );
      if (resetErr) throw resetErr;
      setNotice("密码重置邮件已发送，请查收邮箱并点击链接设置新密码。");
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  const handleResendVerification = async () => {
    const target = pendingResendEmail || email.trim();
    if (!target) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const nextPath =
        pendingResendType === "email_change" ? "/?upgrade=set-password" : "/";
      const { error: resendErr } = await supabase.auth.resend({
        type: pendingResendType,
        email: target,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(window.location.origin, nextPath),
        },
      });
      if (resendErr) throw resendErr;
      setNotice(`已重新向 ${target} 发送验证邮件，请查收收件箱。`);
    } catch (err) {
      setError(formatAuthErrorZh(err instanceof Error ? err : String(err)));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="账号与身份管理"
      data-testid="account-dialog"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#243049] bg-[#0f1522] p-5 shadow-2xl space-y-4 text-slate-100">
        <div className="flex items-center justify-between border-b border-[#1e2738] pb-3">
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">
              {mode === "set-password"
                ? "完成升级：设置登录密码"
                : mode === "upgrade"
                  ? "访客升级为正式账号"
                  : mode === "register"
                    ? "邮箱注册新账号"
                    : mode === "forgot"
                      ? "重置登录密码"
                      : mode === "login"
                        ? "邮箱密码登录"
                        : "当前账号信息"}
            </h2>
          </div>
          <Button
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label="关闭弹窗"
            data-testid="account-dialog-close"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        {/* Mode switch tabs when guest or logging in */}
        {mode !== "profile" && mode !== "set-password" && (
          <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#1e2738] bg-[#0b1019] p-1 text-xs">
            <button
              type="button"
              onClick={() => switchMode("login")}
              data-testid="auth-tab-login"
              className={`rounded-lg py-1.5 font-medium transition-colors cursor-pointer ${
                mode === "login" || mode === "forgot"
                  ? "bg-[#1f2a40] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              登录
            </button>
            <button
              type="button"
              onClick={() => switchMode("register")}
              data-testid="auth-tab-register"
              className={`rounded-lg py-1.5 font-medium transition-colors cursor-pointer ${
                mode === "register"
                  ? "bg-[#1f2a40] text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              注册新账号
            </button>
            {isGuest && account ? (
              <button
                type="button"
                onClick={() => switchMode("upgrade")}
                data-testid="auth-tab-upgrade"
                className={`rounded-lg py-1.5 font-medium transition-colors cursor-pointer ${
                  mode === "upgrade"
                    ? "bg-indigo-600 text-white"
                    : "text-indigo-300 hover:text-indigo-200"
                }`}
              >
                访客升级
              </button>
            ) : (
              <button
                type="button"
                onClick={() => switchMode("forgot")}
                className={`rounded-lg py-1.5 font-medium transition-colors cursor-pointer ${
                  mode === "forgot"
                    ? "bg-[#1f2a40] text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                忘记密码
              </button>
            )}
          </div>
        )}

        {error && (
          <div
            className="flex items-start gap-2 rounded-xl border border-red-500/35 bg-red-950/30 p-3 text-xs text-red-200"
            data-testid="auth-error-banner"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <div className="space-y-1.5">
              <div>{error}</div>
              {error.includes("登录已有账号") && mode === "upgrade" && (
                <button
                  type="button"
                  onClick={() => switchMode("login")}
                  className="text-indigo-300 underline hover:text-indigo-200 cursor-pointer"
                >
                  前往登录已有账号 →
                </button>
              )}
            </div>
          </div>
        )}

        {notice && (
          <div
            className="flex items-start gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 p-3 text-xs text-emerald-200"
            data-testid="auth-notice-banner"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>{notice}</span>
          </div>
        )}

        {/* PROFILE VIEW (verified / formal email user) */}
        {mode === "profile" && account && !account.isAnonymous && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#212b3f] bg-[#0b1019] p-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">当前邮箱</span>
                <span className="font-medium text-white" data-testid="profile-email">
                  {account.email}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">邮箱验证状态</span>
                {account.emailVerified ? (
                  <Badge variant="success" data-testid="profile-verified-badge">
                    已验证
                  </Badge>
                ) : (
                  <Badge variant="warning" data-testid="profile-verified-badge">
                    待验证
                  </Badge>
                )}
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">账号角色</span>
                <Badge variant={account.role === "admin" ? "default" : "secondary"}>
                  {account.role === "admin" ? "管理员" : "普通用户"}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400">用户 ID</span>
                <span className="font-mono text-[11px] text-slate-300" data-testid="profile-uid">
                  {account.id}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              {account.role === "admin" && (
                <Button asChild variant="default" className="w-full" data-testid="go-admin-btn">
                  <Link href="/admin">
                    <Shield className="h-4 w-4" />
                    进入管理员后台 (/admin)
                  </Link>
                </Button>
              )}
              <Button
                variant="outline"
                className="w-full"
                onClick={() => switchMode("set-password")}
                data-testid="open-set-password-btn"
              >
                <KeyRound className="h-4 w-4" />
                设置 / 修改登录密码
              </Button>
              <Button
                variant="destructive"
                className="w-full"
                onClick={async () => {
                  setLoading(true);
                  try {
                    await onSignOut();
                    onClose();
                  } finally {
                    setLoading(false);
                  }
                }}
                disabled={loading}
                data-testid="logout-btn"
              >
                <LogOut className="h-4 w-4" />
                退出登录
              </Button>
            </div>
          </div>
        )}

        {/* LOGIN VIEW */}
        {mode === "login" && (
          <form onSubmit={handleLogin} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="login-email">
                邮箱地址
              </label>
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                data-testid="login-email-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="block text-xs text-slate-300" htmlFor="login-password">
                  密码
                </label>
                <button
                  type="button"
                  onClick={() => switchMode("forgot")}
                  data-testid="forgot-password-link"
                  className="text-[11px] text-indigo-400 hover:text-indigo-300 cursor-pointer"
                >
                  忘记密码？
                </button>
              </div>
              <input
                id="login-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                data-testid="login-password-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={loading}
              data-testid="login-submit-btn"
            >
              <LogIn className="h-4 w-4" />
              {loading ? "登录中…" : "登录账号"}
            </Button>

            {pendingResendEmail && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={loading}
                onClick={handleResendVerification}
                data-testid="resend-verification-btn"
              >
                <Mail className="h-4 w-4" />
                重发验证邮件至 {pendingResendEmail}
              </Button>
            )}
          </form>
        )}

        {/* REGISTER NEW ACCOUNT VIEW */}
        {mode === "register" && (
          <form onSubmit={handleRegister} className="space-y-3">
            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="reg-email">
                邮箱地址
              </label>
              <input
                id="reg-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                data-testid="register-email-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="reg-password">
                登录密码（至少 8 位）
              </label>
              <input
                id="reg-password"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="设置至少 8 位密码"
                data-testid="register-password-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={loading}
              data-testid="register-submit-btn"
            >
              <UserPlus className="h-4 w-4" />
              {loading ? "提交中…" : "注册并发送验证邮件"}
            </Button>

            {pendingResendEmail && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={loading}
                onClick={handleResendVerification}
                data-testid="resend-verification-btn"
              >
                <Mail className="h-4 w-4" />
                重发验证邮件
              </Button>
            )}
          </form>
        )}

        {/* IN-PLACE GUEST UPGRADE VIEW */}
        {mode === "upgrade" && (
          <form onSubmit={handleUpgradeGuest} className="space-y-3">
            <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3 text-xs leading-relaxed text-indigo-100">
              将新邮箱绑定到当前访客身份（UID 保持不变），验证邮箱并设置密码后，即可在任意浏览器登录并继续使用当前的全部项目、对话与版本。若邮箱已有账号，请直接登录，系统不会自动合并或覆盖项目。
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="upgrade-email">
                绑定新邮箱地址
              </label>
              <input
                id="upgrade-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="输入尚未注册的新邮箱"
                data-testid="upgrade-email-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={loading}
              data-testid="upgrade-submit-btn"
            >
              <Mail className="h-4 w-4" />
              {loading ? "发送中…" : "发送升级验证邮件"}
            </Button>

            {pendingResendEmail && (
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={loading}
                onClick={handleResendVerification}
                data-testid="resend-verification-btn"
              >
                <Mail className="h-4 w-4" />
                重发升级验证邮件至 {pendingResendEmail}
              </Button>
            )}
          </form>
        )}

        {/* SET PASSWORD AFTER UPGRADE OR PROFILE PASSWORD CHANGE */}
        {mode === "set-password" && (
          <form onSubmit={handleSetPassword} className="space-y-3">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 p-3 text-xs leading-relaxed text-emerald-100">
              邮箱 <strong>{account?.email}</strong> 已验证（用户 ID 保持不变）。请设置登录密码，完成后可在其他浏览器直接登录并查看原项目。
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="set-pwd">
                设置密码（至少 8 位）
              </label>
              <input
                id="set-pwd"
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入登录密码"
                data-testid="set-password-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-xs text-slate-300" htmlFor="set-pwd-confirm">
                确认密码
              </label>
              <input
                id="set-pwd-confirm"
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="再次输入登录密码"
                data-testid="set-password-confirm-input"
                className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={loading}
              data-testid="set-password-submit-btn"
            >
              <KeyRound className="h-4 w-4" />
              {loading ? "保存中…" : "确认保存密码"}
            </Button>
          </form>
        )}

        {/* FORGOT PASSWORD VIEW */}
        {mode === "forgot" && (
          <form onSubmit={handleForgotPassword} className="space-y-3">
            <p className="text-xs text-slate-400">
              输入你的注册邮箱，系统将发送密码重置链接，点击后即可设置新密码。
            </p>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              data-testid="forgot-email-input"
              className="w-full rounded-lg border border-[#263147] bg-[#0b1019] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
            />
            <Button
              type="submit"
              className="w-full"
              disabled={loading}
              data-testid="forgot-submit-btn"
            >
              <Mail className="h-4 w-4" />
              {loading ? "发送中…" : "发送密码重置邮件"}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
