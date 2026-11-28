import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  authErrorResponse,
  getActiveAuthenticatedContext,
} from "@/lib/auth/server-auth";
import { getSupabaseAdminClient, hasSupabaseAdminKey } from "@/lib/supabase/admin";
import {
  clearRecoveryCookieOptions,
  executeCompleteRecovery,
  RECOVERY_COOKIE_NAME,
  type ClaimRecoveryOutcome,
} from "@/lib/auth/recovery-cookie";
import { resolveAllowedOriginFromRequest } from "@/lib/auth/redirects";

export const runtime = "nodejs";

/**
 * Completes a password reset using server-side atomic single-use claim/consume in Postgres,
 * bound strictly to the verified `(user_id, session_id)` pair.
 */
export async function POST(request: Request) {
  const auth = await getActiveAuthenticatedContext(request);
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  if (auth.account.isAnonymous || !auth.sessionId) {
    return NextResponse.json(
      {
        code: "RECOVERY_SESSION_REQUIRED",
        message: "当前没有有效的密码重置会话，请通过密码重置邮件链接进入本页。",
      },
      { status: 403 }
    );
  }

  if (!hasSupabaseAdminKey()) {
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "服务端重置校验配置缺失。" },
      { status: 500 }
    );
  }

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(RECOVERY_COOKIE_NAME)?.value;

  const body = (await request.json().catch(() => null)) as { password?: unknown } | null;
  const password = typeof body?.password === "string" ? body.password : "";

  const admin = getSupabaseAdminClient();
  const result = await executeCompleteRecovery(
    {
      claimSession: async (params) => {
        const { data, error } = await admin.rpc("claim_password_recovery_session", {
          p_token_hash: params.tokenHash,
          p_user_id: params.userId,
          p_session_id: params.sessionId,
        });
        return {
          data: (data as ClaimRecoveryOutcome | null) ?? null,
          error: error ? { message: error.message } : null,
        };
      },
      updatePassword: async (newPassword) => {
        const { error } = await auth.supabase.auth.updateUser({
          password: newPassword,
        });
        return {
          error: error ? { code: error.code, message: error.message } : null,
        };
      },
      consumeSession: async (params) => {
        const { data, error } = await admin.rpc("consume_password_recovery_session", {
          p_token_hash: params.tokenHash,
          p_user_id: params.userId,
          p_session_id: params.sessionId,
        });
        return {
          data: (data as { consumed: boolean } | null) ?? null,
          error: error ? { message: error.message } : null,
        };
      },
      releaseSession: async (params) => {
        const { data, error } = await admin.rpc("release_password_recovery_session", {
          p_token_hash: params.tokenHash,
          p_user_id: params.userId,
          p_session_id: params.sessionId,
        });
        return {
          data: (data as { released: boolean } | null) ?? null,
          error: error ? { message: error.message } : null,
        };
      },
    },
    {
      rawToken,
      userId: auth.user.id,
      sessionId: auth.sessionId,
      password,
    }
  );

  const origin = resolveAllowedOriginFromRequest(request);
  const response = result.ok
    ? NextResponse.json({ ok: true }, { status: 200 })
    : NextResponse.json(
        {
          code: result.code,
          message: result.message,
          retryable: result.retryable,
        },
        { status: result.status }
      );

  if (result.clearCookie) {
    response.cookies.set(
      RECOVERY_COOKIE_NAME,
      "",
      clearRecoveryCookieOptions(origin.startsWith("https://"))
    );
  }

  return response;
}
