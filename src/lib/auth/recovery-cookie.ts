import crypto from "node:crypto";
import { formatAuthErrorZh } from "@/lib/auth/errors";

export const RECOVERY_COOKIE_NAME = "atoms_recovery_session";
export const RECOVERY_TTL_SECONDS = 10 * 60; // 10 minutes

/**
 * Generates a cryptographically random 256-bit opaque token for the recovery cookie.
 * Does NOT depend on any external service API key (Supabase/Model/Resend).
 */
export function generateOpaqueRecoveryToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Computes the SHA-256 hex digest stored in Postgres (`password_recovery_sessions.token_hash`).
 */
export function hashRecoveryToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
}

/**
 * Extracts the Supabase Auth `session_id` claim from an authenticated JWT access token.
 */
export function extractSessionIdFromAccessToken(
  accessToken: string | null | undefined
): string | null {
  if (!accessToken || typeof accessToken !== "string") return null;
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { session_id?: unknown };
    if (typeof payload.session_id === "string" && payload.session_id.trim().length > 0) {
      return payload.session_id.trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Checks whether a Supabase JWT access token contains an authentication method reference
 * (`amr`) proving the PKCE session was established via a password recovery flow.
 */
export function hasRecoveryAmrClaim(accessToken: string | null | undefined): boolean {
  if (!accessToken || typeof accessToken !== "string") return false;
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { amr?: Array<{ method?: string }> };
    if (!Array.isArray(payload.amr)) return false;
    return payload.amr.some((entry) => entry?.method === "recovery");
  } catch {
    return false;
  }
}

export function recoveryCookieOptions(isSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecure,
    path: "/",
    maxAge: RECOVERY_TTL_SECONDS,
  };
}

export function clearRecoveryCookieOptions(isSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecure,
    path: "/",
    maxAge: 0,
  };
}

export type ClaimRecoveryOutcome =
  | { outcome: "claimed"; id: string; expires_at: string }
  | { outcome: "missing" | "invalid" | "session_mismatch" | "consumed" | "expired" | "in_progress" };

export interface CompleteRecoveryDeps {
  claimSession: (params: {
    tokenHash: string;
    userId: string;
    sessionId: string;
  }) => Promise<{ data: ClaimRecoveryOutcome | null; error: { message: string } | null }>;
  updatePassword: (
    password: string
  ) => Promise<{ error: { code?: string; message?: string } | null }>;
  consumeSession: (params: {
    tokenHash: string;
    userId: string;
    sessionId: string;
  }) => Promise<{ data: { consumed: boolean } | null; error: { message: string } | null }>;
  releaseSession: (params: {
    tokenHash: string;
    userId: string;
    sessionId: string;
  }) => Promise<{ data: { released: boolean } | null; error: { message: string } | null }>;
}

export type CompleteRecoveryResult =
  | { ok: true; status: 200; clearCookie: true }
  | {
      ok: false;
      status: 400 | 403 | 409 | 500;
      code: string;
      message: string;
      clearCookie: boolean;
      retryable: boolean;
    };

/**
 * Pure, cross-instance atomic single-use password recovery execution:
 * 1. Validates password strength BEFORE claiming so form errors preserve retry state.
 * 2. Atomically claims the DB recovery token (`active -> completing`) bound to `(userId, sessionId)`,
 *    preventing concurrent double-completion (409) and replay of consumed/expired tokens (403).
 * 3. If `updatePassword` fails (e.g. `same_password` or upstream hiccup), releases the token
 *    back to `active` (preserving expiry) so the user can retry without losing their valid link.
 * 4. Once `updatePassword` succeeds, atomically marks the token `consumed` in Postgres so even
 *    replaying the raw Cookie value across server instances is permanently rejected.
 */
export async function executeCompleteRecovery(
  deps: CompleteRecoveryDeps,
  input: {
    rawToken: string | null | undefined;
    userId: string;
    sessionId: string | null;
    password: string;
  }
): Promise<CompleteRecoveryResult> {
  const trimmedToken = input.rawToken?.trim() ?? "";
  if (trimmedToken.length < 16 || !input.sessionId) {
    return {
      ok: false,
      status: 403,
      code: "RECOVERY_SESSION_REQUIRED",
      message: "当前没有有效的密码重置会话，请通过密码重置邮件链接进入本页。",
      clearCookie: true,
      retryable: false,
    };
  }

  if (typeof input.password !== "string" || input.password.length < 8 || input.password.length > 128) {
    return {
      ok: false,
      status: 400,
      code: "WEAK_PASSWORD",
      message: "新密码长度至少需要 8 位字符（不超过 128 位）。",
      clearCookie: false,
      retryable: true,
    };
  }

  const tokenHash = hashRecoveryToken(trimmedToken);
  const claimParams = {
    tokenHash,
    userId: input.userId,
    sessionId: input.sessionId,
  };

  let claimRes: { data: ClaimRecoveryOutcome | null; error: { message: string } | null };
  try {
    claimRes = await deps.claimSession(claimParams);
  } catch (err) {
    claimRes = {
      data: null,
      error: { message: err instanceof Error ? err.message : "claim failed" },
    };
  }

  if (claimRes.error || !claimRes.data) {
    return {
      ok: false,
      status: 500,
      code: "RECOVERY_CHECK_FAILED",
      message: "校验密码重置状态失败，请稍后重试。",
      clearCookie: false,
      retryable: true,
    };
  }

  switch (claimRes.data.outcome) {
    case "consumed":
      return {
        ok: false,
        status: 403,
        code: "RECOVERY_ALREADY_USED",
        message: "该密码重置链接已被使用，请重新发送密码重置邮件。",
        clearCookie: true,
        retryable: false,
      };
    case "expired":
      return {
        ok: false,
        status: 403,
        code: "RECOVERY_EXPIRED",
        message: "密码重置会话已过期，请重新发送密码重置邮件。",
        clearCookie: true,
        retryable: false,
      };
    case "in_progress":
      return {
        ok: false,
        status: 409,
        code: "RECOVERY_IN_PROGRESS",
        message: "密码重置正在提交中，请勿重复提交。",
        clearCookie: false,
        retryable: false,
      };
    case "missing":
    case "invalid":
    case "session_mismatch":
      return {
        ok: false,
        status: 403,
        code: "RECOVERY_SESSION_REQUIRED",
        message: "当前没有与本登录会话匹配的密码重置凭证，请通过重置邮件链接重新进入。",
        clearCookie: true,
        retryable: false,
      };
    case "claimed":
      break;
  }

  let updateErr: { code?: string; message?: string } | null = null;
  try {
    const res = await deps.updatePassword(input.password);
    updateErr = res.error;
  } catch (err) {
    updateErr = {
      code: "PASSWORD_UPDATE_FAILED",
      message: err instanceof Error ? err.message : "update failed",
    };
  }

  if (updateErr) {
    // Release claim back to active so user can fix the error (e.g. same_password) and retry within TTL
    await deps.releaseSession(claimParams).catch(() => {});
    return {
      ok: false,
      status: 400,
      code: updateErr.code || "PASSWORD_UPDATE_FAILED",
      message: formatAuthErrorZh(updateErr),
      clearCookie: false,
      retryable: true,
    };
  }

  // Mark permanently consumed in Postgres (retry transient errors so token stays single-use)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const consumed = await deps.consumeSession(claimParams);
      if (!consumed.error && consumed.data?.consumed) {
        break;
      }
    } catch {
      // Retry
    }
  }

  return {
    ok: true,
    status: 200,
    clearCookie: true,
  };
}
