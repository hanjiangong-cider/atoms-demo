import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  resolveAllowedOriginFromRequest,
  sanitizeNextPath,
} from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

export const runtime = "nodejs";

const ALLOWED_OTP_TYPES = new Set<EmailOtpType>([
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
]);

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const origin = resolveAllowedOriginFromRequest(request);
  const safeNext = sanitizeNextPath(url.searchParams.get("next"));

  const errorParam = url.searchParams.get("error");
  const errorCode = url.searchParams.get("error_code");
  const errorDesc = url.searchParams.get("error_description");

  if (errorParam || errorCode) {
    const friendly = formatAuthErrorZh({
      code: errorCode || errorParam,
      message: errorDesc,
    });
    const errorTarget =
      safeNext.startsWith("/auth/reset-password")
        ? new URL("/auth/reset-password", origin)
        : new URL("/auth/verify", origin);
    errorTarget.searchParams.set("status", "error");
    errorTarget.searchParams.set("message", friendly);
    return NextResponse.redirect(errorTarget);
  }

  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const rawType = url.searchParams.get("type");

  const supabase = await createSupabaseServerClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      const friendly = formatAuthErrorZh(error);
      const errorTarget =
        safeNext.startsWith("/auth/reset-password")
          ? new URL("/auth/reset-password", origin)
          : new URL("/auth/verify", origin);
      errorTarget.searchParams.set("status", "error");
      errorTarget.searchParams.set("message", friendly);
      return NextResponse.redirect(errorTarget);
    }

    const dest = new URL(safeNext, origin);
    if (safeNext.startsWith("/auth/reset-password")) {
      dest.searchParams.set("verified", "1");
    }
    return NextResponse.redirect(dest);
  }

  if (tokenHash && rawType && ALLOWED_OTP_TYPES.has(rawType as EmailOtpType)) {
    const otpType = rawType as EmailOtpType;
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: otpType,
    });

    if (error) {
      const friendly = formatAuthErrorZh(error);
      const errorTarget =
        otpType === "recovery" || safeNext.startsWith("/auth/reset-password")
          ? new URL("/auth/reset-password", origin)
          : new URL("/auth/verify", origin);
      errorTarget.searchParams.set("status", "error");
      errorTarget.searchParams.set("message", friendly);
      return NextResponse.redirect(errorTarget);
    }

    if (otpType === "recovery" || safeNext.startsWith("/auth/reset-password")) {
      const dest = new URL("/auth/reset-password", origin);
      dest.searchParams.set("verified", "1");
      return NextResponse.redirect(dest);
    }

    if (otpType === "email_change" && safeNext === "/") {
      const dest = new URL("/", origin);
      dest.searchParams.set("upgrade", "set-password");
      return NextResponse.redirect(dest);
    }

    return NextResponse.redirect(new URL(safeNext, origin));
  }

  const fallbackError = new URL("/auth/verify", origin);
  fallbackError.searchParams.set("status", "error");
  fallbackError.searchParams.set(
    "message",
    "认证回调缺少有效凭证，可能链接已失效或已被使用，请重新发送邮件。"
  );
  return NextResponse.redirect(fallbackError);
}
