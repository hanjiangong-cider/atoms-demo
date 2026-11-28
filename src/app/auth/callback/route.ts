import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getSupabaseAdminClient, hasSupabaseAdminKey } from "@/lib/supabase/admin";
import {
  resolveAllowedOriginFromRequest,
  sanitizeNextPath,
} from "@/lib/auth/redirects";
import {
  clearRecoveryCookieOptions,
  extractSessionIdFromAccessToken,
  generateOpaqueRecoveryToken,
  hashRecoveryToken,
  hasRecoveryAmrClaim,
  RECOVERY_COOKIE_NAME,
  RECOVERY_TTL_SECONDS,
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

/**
 * Issues a server-side single-use opaque recovery token in Postgres bound strictly
 * to the verified `(userId, sessionId)` pair and sets the HttpOnly cookie.
 */
async function redirectWithServerRecoverySession(
  origin: string,
  userId: string | undefined,
  accessToken: string | undefined
): Promise<NextResponse> {
  const sessionId = extractSessionIdFromAccessToken(accessToken);

  if (!userId || !sessionId || !hasSupabaseAdminKey()) {
    const errorTarget = new URL("/auth/reset-password", origin);
    errorTarget.searchParams.set("status", "error");
    errorTarget.searchParams.set(
      "message",
      "密码重置会话校验失败，请重新发送密码重置邮件。"
    );
    return redirectWithClearedRecoveryCookie(errorTarget, origin);
  }

  const rawToken = generateOpaqueRecoveryToken();
  const tokenHash = hashRecoveryToken(rawToken);
  const admin = getSupabaseAdminClient();

  const { error } = await admin.rpc("create_password_recovery_session", {
    p_token_hash: tokenHash,
    p_user_id: userId,
    p_session_id: sessionId,
    p_ttl_seconds: RECOVERY_TTL_SECONDS,
  });

  if (error) {
    const errorTarget = new URL("/auth/reset-password", origin);
    errorTarget.searchParams.set("status", "error");
    errorTarget.searchParams.set(
      "message",
      "建立密码重置凭证失败，请重新发送密码重置邮件。"
    );
    return redirectWithClearedRecoveryCookie(errorTarget, origin);
  }

  const response = NextResponse.redirect(new URL("/auth/reset-password", origin));
  response.cookies.set(
    RECOVERY_COOKIE_NAME,
    rawToken,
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
      const accessToken = data.session?.access_token;
      const isGenuineRecovery = Boolean(userId) && hasRecoveryAmrClaim(accessToken);
      if (!isGenuineRecovery) {
        const errorTarget = new URL("/auth/reset-password", origin);
        errorTarget.searchParams.set("status", "error");
        errorTarget.searchParams.set(
          "message",
          "当前回调不是有效的密码重置凭证，请重新发送密码重置邮件。"
        );
        return redirectWithClearedRecoveryCookie(errorTarget, origin);
      }
      return redirectWithServerRecoverySession(origin, userId, accessToken);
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
      const accessToken = data.session?.access_token;
      return redirectWithServerRecoverySession(origin, userId, accessToken);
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
