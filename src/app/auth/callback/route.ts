import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  resolveAllowedOriginFromRequest,
  sanitizeNextPath,
} from "@/lib/auth/redirects";
import {
  clearRecoveryCookieOptions,
  createRecoveryCookieValue,
  getRecoverySigningSecret,
  hasRecoveryAmrClaim,
  RECOVERY_COOKIE_NAME,
  recoveryCookieOptions,
} from "@/lib/auth/recovery-cookie";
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

function isHttpsOrigin(origin: string): boolean {
  return origin.startsWith("https://");
}

function redirectWithClearedRecoveryCookie(dest: URL, origin: string): NextResponse {
  const response = NextResponse.redirect(dest);
  response.cookies.set(
    RECOVERY_COOKIE_NAME,
    "",
    clearRecoveryCookieOptions(isHttpsOrigin(origin))
  );
  return response;
}

function redirectWithRecoveryCookie(
  dest: URL,
  origin: string,
  userId: string
): NextResponse {
  const response = NextResponse.redirect(dest);
  const signed = createRecoveryCookieValue(userId, getRecoverySigningSecret());
  response.cookies.set(
    RECOVERY_COOKIE_NAME,
    signed,
    recoveryCookieOptions(isHttpsOrigin(origin))
  );
  return response;
}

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
    const errorTarget = safeNext.startsWith("/auth/reset-password")
      ? new URL("/auth/reset-password", origin)
      : new URL("/auth/verify", origin);
    errorTarget.searchParams.set("status", "error");
    errorTarget.searchParams.set("message", friendly);
    return redirectWithClearedRecoveryCookie(errorTarget, origin);
  }

  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const rawType = url.searchParams.get("type");

  const supabase = await createSupabaseServerClient();

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      const friendly = formatAuthErrorZh(error);
      const errorTarget = safeNext.startsWith("/auth/reset-password")
        ? new URL("/auth/reset-password", origin)
        : new URL("/auth/verify", origin);
      errorTarget.searchParams.set("status", "error");
      errorTarget.searchParams.set("message", friendly);
      return redirectWithClearedRecoveryCookie(errorTarget, origin);
    }

    if (safeNext.startsWith("/auth/reset-password")) {
      const userId = data.session?.user?.id ?? data.user?.id;
      const isGenuineRecovery =
        Boolean(userId) && hasRecoveryAmrClaim(data.session?.access_token);
      if (!isGenuineRecovery || !userId) {
        const errorTarget = new URL("/auth/reset-password", origin);
        errorTarget.searchParams.set("status", "error");
        errorTarget.searchParams.set(
          "message",
          "当前回调不是有效的密码重置凭证，请重新发送密码重置邮件。"
        );
        return redirectWithClearedRecoveryCookie(errorTarget, origin);
      }
      return redirectWithRecoveryCookie(
        new URL("/auth/reset-password", origin),
        origin,
        userId
      );
    }

    return redirectWithClearedRecoveryCookie(new URL(safeNext, origin), origin);
  }

  if (tokenHash && rawType && ALLOWED_OTP_TYPES.has(rawType as EmailOtpType)) {
    const otpType = rawType as EmailOtpType;
    const { data, error } = await supabase.auth.verifyOtp({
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
      return redirectWithClearedRecoveryCookie(errorTarget, origin);
    }

    if (otpType === "recovery") {
      const userId = data.user?.id ?? data.session?.user?.id;
      if (!userId) {
        const errorTarget = new URL("/auth/reset-password", origin);
        errorTarget.searchParams.set("status", "error");
        errorTarget.searchParams.set(
          "message",
          "密码重置会话校验失败，请重新发送密码重置邮件。"
        );
        return redirectWithClearedRecoveryCookie(errorTarget, origin);
      }
      return redirectWithRecoveryCookie(
        new URL("/auth/reset-password", origin),
        origin,
        userId
      );
    }

    if (safeNext.startsWith("/auth/reset-password")) {
      const errorTarget = new URL("/auth/reset-password", origin);
      errorTarget.searchParams.set("status", "error");
      errorTarget.searchParams.set(
        "message",
        "该链接并非密码重置链接，无法用于重置密码。"
      );
      return redirectWithClearedRecoveryCookie(errorTarget, origin);
    }

    if (otpType === "email_change" && safeNext === "/") {
      const dest = new URL("/", origin);
      dest.searchParams.set("upgrade", "set-password");
      return redirectWithClearedRecoveryCookie(dest, origin);
    }

    return redirectWithClearedRecoveryCookie(new URL(safeNext, origin), origin);
  }

  const fallbackError = new URL("/auth/verify", origin);
  fallbackError.searchParams.set("status", "error");
  fallbackError.searchParams.set(
    "message",
    "认证回调缺少有效凭证，可能链接已失效或已被使用，请重新发送邮件。"
  );
  return redirectWithClearedRecoveryCookie(fallbackError, origin);
}
