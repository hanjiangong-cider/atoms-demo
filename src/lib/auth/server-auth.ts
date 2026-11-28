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
      profile: UserProfileRecord;
      account: CurrentAccountInfo;
    }
  | {
      ok: false;
      status: 401 | 403;
      code: "UNAUTHORIZED" | "ACCOUNT_DISABLED";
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
      code: "UNAUTHORIZED" | "ACCOUNT_DISABLED" | "FORBIDDEN" | "ADMIN_NOT_CONFIGURED";
      message: string;
    };

function buildFallbackProfile(user: User): UserProfileRecord {
  const isAnon = Boolean(user.is_anonymous || !user.email);
  return {
    id: user.id,
    email: user.email ?? null,
    is_anonymous: isAnon,
    email_confirmed_at: user.email_confirmed_at ?? null,
    role: "user",
    status: "active",
    disabled_at: null,
    disabled_by: null,
    disabled_reason: null,
    created_at: user.created_at ?? new Date().toISOString(),
    updated_at: user.updated_at ?? new Date().toISOString(),
  };
}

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

async function fetchUserProfile(
  supabase: SupabaseClient,
  user: User
): Promise<UserProfileRecord> {
  // Prefer admin client if available so disabled status is authoritative even if RLS changes
  if (hasSupabaseAdminKey()) {
    const admin = getSupabaseAdminClient();
    const { data } = await admin
      .from("user_profiles")
      .select("*")
      .eq("id", user.id)
      .maybeSingle();
    if (data) {
      return data as UserProfileRecord;
    }
  }

  const { data } = await supabase
    .from("user_profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  return (data as UserProfileRecord | null) ?? buildFallbackProfile(user);
}

/**
 * Verifies authenticated Supabase user AND enforces that the account is not disabled.
 */
export async function getActiveAuthenticatedContext(
  request?: Request
): Promise<ActiveAuthResult> {
  const { supabase, user, banned } = await getAuthenticatedSupabase(request);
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

  const profile = await fetchUserProfile(supabase, user);

  if (profile.status === "disabled") {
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
    profile,
    account: toCurrentAccountInfo(user, profile),
  };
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
