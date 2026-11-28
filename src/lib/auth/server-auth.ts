import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import { getSupabaseAdminClient, hasSupabaseAdminKey } from "@/lib/supabase/admin";
import type { CurrentAccountInfo, UserProfileRecord } from "@/lib/types";

export type ActiveAuthResult =
  | {
      ok: true;
      supabase: SupabaseClient;
      user: User;
      sessionId: string | null;
      profile: UserProfileRecord;
      account: CurrentAccountInfo;
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      code: "UNAUTHORIZED" | "ACCOUNT_DISABLED" | "ACCOUNT_STATUS_UNAVAILABLE";
      message: string;
    };

export type AdminAuthResult =
  | {
      ok: true;
      adminUser: User;
      adminProfile: UserProfileRecord;
      adminClient: SupabaseClient;
    }
  | {
      ok: false;
      status: 401 | 403 | 503;
      code:
        | "UNAUTHORIZED"
        | "ACCOUNT_DISABLED"
        | "ACCOUNT_STATUS_UNAVAILABLE"
        | "FORBIDDEN"
        | "ADMIN_NOT_CONFIGURED";
      message: string;
    };

export type ProfileLookupResult =
  | { ok: true; profile: UserProfileRecord }
  | { ok: false; reason: "query_error" | "missing_profile" };

export function toCurrentAccountInfo(
  user: User,
  profile: UserProfileRecord
): CurrentAccountInfo {
  const isAnonymous = Boolean(user.is_anonymous ?? profile.is_anonymous);
  return {
    id: user.id,
    email: user.email ?? profile.email ?? null,
    pendingEmail: user.new_email ?? null,
    isAnonymous,
    emailVerified: Boolean(user.email_confirmed_at || profile.email_confirmed_at),
    role: profile.role,
    status: profile.status,
    disabledReason: profile.disabled_reason,
    createdAt: profile.created_at,
  };
}

/**
 * Authoritatively fetches the user's profile row.
 * Strictly fail-closed: any query error or missing profile row returns { ok: false }
 * and NEVER synthesizes an active fallback profile.
 */
async function fetchUserProfile(
  supabase: SupabaseClient,
  userId: string
): Promise<ProfileLookupResult> {
  if (hasSupabaseAdminKey()) {
    const admin = getSupabaseAdminClient();
    const { data, error } = await admin
      .from("user_profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();

    if (error) {
      return { ok: false, reason: "query_error" };
    }
    if (!data) {
      return { ok: false, reason: "missing_profile" };
    }
    return { ok: true, profile: data as UserProfileRecord };
  }

  const { data, error } = await supabase
    .from("user_profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();

  if (error) {
    return { ok: false, reason: "query_error" };
  }
  if (!data) {
    return { ok: false, reason: "missing_profile" };
  }
  return { ok: true, profile: data as UserProfileRecord };
}

export interface ActiveAuthDeps {
  getSession: () => Promise<{
    supabase: SupabaseClient;
    user: User | null;
    sessionId?: string | null;
    banned?: boolean;
  }>;
  lookupProfile: (
    supabase: SupabaseClient,
    userId: string
  ) => Promise<ProfileLookupResult>;
}

/**
 * Pure, dependency-injectable auth resolver enforcing active status with fail-closed semantics.
 */
export async function resolveActiveAuthenticatedContext(
  deps: ActiveAuthDeps
): Promise<ActiveAuthResult> {
  const { supabase, user, sessionId = null, banned } = await deps.getSession();

  if (banned) {
    return {
      ok: false,
      status: 403,
      code: "ACCOUNT_DISABLED",
      message: "该账号已被管理员停用，无法继续使用受保护功能。",
    };
  }

  if (!user) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "请先建立访客会话或登录邮箱账号。",
    };
  }

  let profileResult: ProfileLookupResult;
  try {
    profileResult = await deps.lookupProfile(supabase, user.id);
  } catch {
    profileResult = { ok: false, reason: "query_error" };
  }

  if (!profileResult.ok) {
    return {
      ok: false,
      status: 503,
      code: "ACCOUNT_STATUS_UNAVAILABLE",
      message: "无法确认当前账号启用状态，为保障安全已拒绝本次访问，请稍后重试。",
    };
  }

  const { profile } = profileResult;

  if (profile.status !== "active") {
    return {
      ok: false,
      status: 403,
      code: "ACCOUNT_DISABLED",
      message: "该账号已被管理员停用，无法继续使用受保护功能。",
    };
  }

  return {
    ok: true,
    supabase,
    user,
    sessionId,
    profile,
    account: toCurrentAccountInfo(user, profile),
  };
}

/**
 * Verifies authenticated Supabase user AND enforces that the account is confirmed active (fail-closed).
 */
export async function getActiveAuthenticatedContext(
  request?: Request
): Promise<ActiveAuthResult> {
  return resolveActiveAuthenticatedContext({
    getSession: () => getAuthenticatedSupabase(request),
    lookupProfile: fetchUserProfile,
  });
}

/**
 * Strictly verifies admin identity on the server for /admin pages and /api/admin/* endpoints.
 */
export async function requireAdminContext(
  request?: Request
): Promise<AdminAuthResult> {
  if (!hasSupabaseAdminKey()) {
    return {
      ok: false,
      status: 503,
      code: "ADMIN_NOT_CONFIGURED",
      message: "服务端尚未配置 SUPABASE_SECRET_KEY，管理员后台暂不可用。",
    };
  }

  const auth = await getActiveAuthenticatedContext(request);
  if (!auth.ok) {
    return auth;
  }

  if (auth.profile.is_anonymous || auth.profile.role !== "admin") {
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      message: "无权访问管理员后台，仅限已授权的管理员账号操作。",
    };
  }

  return {
    ok: true,
    adminUser: auth.user,
    adminProfile: auth.profile,
    adminClient: getSupabaseAdminClient(),
  };
}

export function authErrorResponse(result: {
  status: number;
  code: string;
  message: string;
}) {
  return NextResponse.json(
    { code: result.code, message: result.message },
    { status: result.status }
  );
}
