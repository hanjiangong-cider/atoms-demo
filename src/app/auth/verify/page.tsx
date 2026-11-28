"use client";

import React, { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Mail, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";
import { buildAuthCallbackUrl } from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

function VerifyPageContent() {
  const params = useSearchParams();
  const status = params.get("status") || "error";
  const message =
    params.get("message") ||
    (status === "success"
      ? "邮箱验证已完成，你可以返回工作台继续使用。"
      : "验证链接无效、已过期或已被使用，请重新发送验证邮件。");

  const [email, setEmail] = useState("");
  const [resendState, setResendState] = useState<{
    loading: boolean;
    success: string | null;
    error: string | null;
  }>({ loading: false, success: null, error: null });

  const handleResend = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) return;
    setResendState({ loading: true, success: null, error: null });
    try {
      const supabase = getSupabaseBrowserClient();
      const { error } = await supabase.auth.resend({
        type: "signup",
        email: trimmed,
        options: {
          emailRedirectTo: buildAuthCallbackUrl(window.location.origin, "/"),
        },
      });
      if (error) {
        throw error;
      }
      setResendState({
        loading: false,
        success: "验证邮件已重新发送，请前往收件箱查收最新链接。",
        error: null,
      });
    } catch (err) {
      setResendState({
        loading: false,
        success: null,
        error: formatAuthErrorZh(err instanceof Error ? err : String(err)),
      });
    }
  };

  const isSuccess = status === "success";

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#090c12] p-6 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-[#222d42] bg-[#101622] p-6 shadow-xl space-y-5">
        <div className="flex flex-col items-center text-center space-y-2.5">
          {isSuccess ? (
            <CheckCircle2 className="h-10 w-10 text-emerald-400" />
          ) : (
            <AlertTriangle className="h-10 w-10 text-amber-400" />
          )}
          <h1 className="text-lg font-semibold text-white">
            {isSuccess ? "邮箱验证成功" : "验证链接已失效或无法使用"}
          </h1>
          <p
            className="text-xs leading-relaxed text-slate-300"
            data-testid="verify-status-message"
          >
            {message}
          </p>
        </div>

        {!isSuccess && (
          <form onSubmit={handleResend} className="space-y-3 border-t border-[#1e2738] pt-4">
            <label className="block text-xs font-medium text-slate-300">
              重新发送注册验证邮件
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="输入注册邮箱地址"
              data-testid="verify-resend-email"
              className="w-full rounded-lg border border-[#263147] bg-[#0c111b] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/70"
            />
            <Button
              type="submit"
              className="w-full"
              disabled={resendState.loading}
              data-testid="verify-resend-btn"
            >
              <Mail className="h-4 w-4" />
              {resendState.loading ? "发送中…" : "重发验证邮件"}
            </Button>
            {resendState.success && (
              <p className="text-xs text-emerald-300">{resendState.success}</p>
            )}
            {resendState.error && (
              <p className="text-xs text-red-300">{resendState.error}</p>
            )}
          </form>
        )}

        <div className="pt-1">
          <Button asChild variant="outline" className="w-full">
            <Link href="/">
              <ArrowLeft className="h-4 w-4" />
              返回工作台
            </Link>
          </Button>
        </div>
      </div>
    </main>
  );
}

export default function VerifyPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#090c12] text-sm text-slate-400">
          正在加载验证状态…
        </main>
      }
    >
      <VerifyPageContent />
    </Suspense>
  );
}
