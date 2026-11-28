import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  authErrorResponse,
  getActiveAuthenticatedContext,
} from "@/lib/auth/server-auth";
import {
  clearRecoveryCookieOptions,
  getRecoverySigningSecret,
  RECOVERY_COOKIE_NAME,
  verifyRecoveryCookieValue,
} from "@/lib/auth/recovery-cookie";
import { resolveAllowedOriginFromRequest } from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

export const runtime = "nodejs";

const completeRecoverySchema = z.object({
  password: z.string().min(8, "新密码长度至少需要 8 位字符。").max(128),
});

/**
 * Completes a password reset ONLY when the browser presents a valid, server-signed
 * recovery cookie matching the active authenticated user. Consumes (clears) the cookie
 * immediately upon success so the recovery state cannot be reused.
 */
export async function POST(request: Request) {
  const auth = await getActiveAuthenticatedContext(request);
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  if (auth.account.isAnonymous) {
    return NextResponse.json(
      {
        code: "RECOVERY_SESSION_REQUIRED",
        message: "当前没有有效的密码重置会话，请通过密码重置邮件链接进入本页。",
      },
      { status: 403 }
    );
  }

  const cookieStore = await cookies();
  const rawCookie = cookieStore.get(RECOVERY_COOKIE_NAME)?.value;

  let secret: string;
  try {
    secret = getRecoverySigningSecret();
  } catch {
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "服务端重置校验配置缺失。" },
      { status: 500 }
    );
  }

  const check = verifyRecoveryCookieValue(rawCookie, auth.user.id, secret);
  if (!check.valid) {
    return NextResponse.json(
      {
        code: "RECOVERY_SESSION_REQUIRED",
        message:
          check.reason === "expired"
            ? "密码重置会话已过期，请重新发送密码重置邮件。"
            : "当前没有有效的密码重置会话（链接可能已过期、已使用或非重置流程进入），请重新发起密码重置。",
      },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = completeRecoverySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        code: "WEAK_PASSWORD",
        message: parsed.error.issues[0]?.message || "新密码长度至少需要 8 位字符。",
      },
      { status: 400 }
    );
  }

  const { error: updateErr } = await auth.supabase.auth.updateUser({
    password: parsed.data.password,
  });

  if (updateErr) {
    return NextResponse.json(
      {
        code: updateErr.code || "PASSWORD_UPDATE_FAILED",
        message: formatAuthErrorZh(updateErr),
      },
      { status: 400 }
    );
  }

  const origin = resolveAllowedOriginFromRequest(request);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(
    RECOVERY_COOKIE_NAME,
    "",
    clearRecoveryCookieOptions(origin.startsWith("https://"))
  );
  return response;
}
