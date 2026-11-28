import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getActiveAuthenticatedContext } from "@/lib/auth/server-auth";
import {
  getRecoverySigningSecret,
  RECOVERY_COOKIE_NAME,
  verifyRecoveryCookieValue,
} from "@/lib/auth/recovery-cookie";

export const runtime = "nodejs";

/**
 * Verifies whether the current browser holds a server-issued, unexpired recovery session
 * bound to the currently authenticated non-anonymous user.
 * Never treats ordinary password sessions or URL query flags as valid recovery sessions.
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

  if (auth.account.isAnonymous) {
    return NextResponse.json(
      { valid: false, reason: "anonymous" },
      { status: 200, headers }
    );
  }

  const cookieStore = await cookies();
  const rawCookie = cookieStore.get(RECOVERY_COOKIE_NAME)?.value;

  let secret: string;
  try {
    secret = getRecoverySigningSecret();
  } catch {
    return NextResponse.json(
      { valid: false, reason: "server_not_configured" },
      { status: 200, headers }
    );
  }

  const check = verifyRecoveryCookieValue(rawCookie, auth.user.id, secret);
  if (!check.valid) {
    return NextResponse.json(
      { valid: false, reason: check.reason },
      { status: 200, headers }
    );
  }

  return NextResponse.json(
    {
      valid: true,
      email: auth.account.email,
    },
    { status: 200, headers }
  );
}
