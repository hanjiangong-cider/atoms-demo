import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getActiveAuthenticatedContext } from "@/lib/auth/server-auth";
import { getSupabaseAdminClient, hasSupabaseAdminKey } from "@/lib/supabase/admin";
import {
  hashRecoveryToken,
  RECOVERY_COOKIE_NAME,
} from "@/lib/auth/recovery-cookie";

export const runtime = "nodejs";

/**
 * Checks Postgres server-side single-use recovery session state bound to the exact
 * authenticated `(user_id, session_id)` pair. Never treats ordinary password sessions
 * or URL flags as valid recovery sessions.
 */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  const auth = await getActiveAuthenticatedContext(request);

  if (!auth.ok) {
    return NextResponse.json(
      {
        valid: false,
        reason:
          auth.code === "ACCOUNT_DISABLED"
            ? "account_disabled"
            : auth.code === "ACCOUNT_STATUS_UNAVAILABLE"
              ? "status_unavailable"
              : "unauthenticated",
      },
      { status: 200, headers }
    );
  }

  if (auth.account.isAnonymous || !auth.sessionId) {
    return NextResponse.json(
      { valid: false, reason: "session_mismatch" },
      { status: 200, headers }
    );
  }

  const cookieStore = await cookies();
  const rawToken = cookieStore.get(RECOVERY_COOKIE_NAME)?.value?.trim();
  if (!rawToken || rawToken.length < 16) {
    return NextResponse.json(
      { valid: false, reason: "missing" },
      { status: 200, headers }
    );
  }

  if (!hasSupabaseAdminKey()) {
    return NextResponse.json(
      { valid: false, reason: "server_not_configured" },
      { status: 200, headers }
    );
  }

  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.rpc("check_password_recovery_session", {
    p_token_hash: hashRecoveryToken(rawToken),
    p_user_id: auth.user.id,
    p_session_id: auth.sessionId,
  });

  if (error || !data) {
    return NextResponse.json(
      { valid: false, reason: "check_failed" },
      { status: 200, headers }
    );
  }

  const parsed = data as { valid: boolean; reason?: string; expires_at?: string };
  if (!parsed.valid) {
    return NextResponse.json(
      { valid: false, reason: parsed.reason ?? "invalid" },
      { status: 200, headers }
    );
  }

  return NextResponse.json(
    {
      valid: true,
      email: auth.account.email,
      expiresAt: parsed.expires_at ?? null,
    },
    { status: 200, headers }
  );
}
