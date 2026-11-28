import type { AdminAuditLogRecord, UserProfileRecord } from "@/lib/types";

export type AdminStatusAction = "disable" | "restore";

export type AdminStatusRpcResult =
  | { outcome: "cannot_modify_self" }
  | { outcome: "forbidden" }
  | { outcome: "not_found" }
  | { outcome: "cannot_modify_admin" }
  | { outcome: "no_change"; user: UserProfileRecord; audit: null }
  | { outcome: "updated"; user: UserProfileRecord; audit: AdminAuditLogRecord };

export interface AdminUserStatusDeps {
  getTargetProfile: (
    targetUserId: string
  ) => Promise<{ data: UserProfileRecord | null; error: { message: string } | null }>;
  updateAuthBan: (
    targetUserId: string,
    banDuration: "876000h" | "none"
  ) => Promise<{ error: { message: string } | null }>;
  commitStatusWithAuditRpc: (params: {
    actorId: string;
    actorEmail: string | null;
    targetUserId: string;
    action: AdminStatusAction;
    reason: string | null;
  }) => Promise<{ data: AdminStatusRpcResult | null; error: { message: string } | null }>;
  logEvent?: (
    level: "info" | "warn" | "error",
    event: string,
    meta: Record<string, string | number | boolean | null | undefined>
  ) => void;
}

export interface AdminUserStatusInput {
  actorId: string;
  actorEmail: string | null;
  targetUserId: string;
  action: AdminStatusAction;
  reason?: string;
}

export type AdminUserStatusOutcome =
  | {
      ok: true;
      status: 200;
      changed: boolean;
      user: UserProfileRecord;
      audit: AdminAuditLogRecord | null;
    }
  | {
      ok: false;
      status: 400 | 403 | 404 | 500;
      code:
        | "CANNOT_MODIFY_SELF"
        | "USER_NOT_FOUND"
        | "CANNOT_MODIFY_ADMIN"
        | "FORBIDDEN"
        | "AUTH_UPDATE_FAILED"
        | "STATUS_AUDIT_COMMIT_FAILED"
        | "STATUS_COMPENSATION_FAILED"
        | "INTERNAL_ERROR";
      message: string;
      compensated?: boolean;
    };

function banDurationForStatus(status: "active" | "disabled"): "876000h" | "none" {
  return status === "disabled" ? "876000h" : "none";
}

function banDurationForAction(action: AdminStatusAction): "876000h" | "none" {
  return action === "disable" ? "876000h" : "none";
}

/**
 * Coordinates Supabase Auth ban status with atomic Postgres profile+audit RPC.
 *
 * Consistency guarantees:
 * 1. DB profile update and admin_audit_logs insert happen inside a single Postgres transaction.
 * 2. If Supabase Auth ban fails, DB is untouched and HTTP 500 is returned.
 * 3. If atomic DB+audit RPC fails (or rejects due to concurrent role change), Supabase Auth ban
 *    is compensated back to the target's prior state, and HTTP 500/403/404 is returned (never 200).
 * 4. Repeat / concurrent identical requests return idempotent { changed: false, audit: null }
 *    while ensuring Auth ban matches committed DB status, without duplicating audit entries.
 */
export async function executeAdminUserStatusChange(
  deps: AdminUserStatusDeps,
  input: AdminUserStatusInput
): Promise<AdminUserStatusOutcome> {
  const { actorId, actorEmail, targetUserId, action } = input;
  const cleanReason = input.reason?.trim() ? input.reason.trim().slice(0, 300) : null;

  if (targetUserId === actorId) {
    return {
      ok: false,
      status: 400,
      code: "CANNOT_MODIFY_SELF",
      message: "不允许停用或修改当前管理员自身账号。",
    };
  }

  const { data: target, error: lookupErr } = await deps.getTargetProfile(targetUserId);
  if (lookupErr) {
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      message: "查询目标账号失败。",
    };
  }
  if (!target) {
    return {
      ok: false,
      status: 404,
      code: "USER_NOT_FOUND",
      message: "目标用户不存在。",
    };
  }
  if (target.role === "admin") {
    return {
      ok: false,
      status: 403,
      code: "CANNOT_MODIFY_ADMIN",
      message: "后台仅允许停用或恢复普通账号，不能修改管理员账号状态。",
    };
  }

  const prevBan = banDurationForStatus(target.status);
  const nextBan = banDurationForAction(action);

  // Step 1: Apply Auth layer ban state first (so disabled accounts cannot refresh/sign in)
  let authUpdateErr: { message: string } | null = null;
  try {
    const res = await deps.updateAuthBan(targetUserId, nextBan);
    authUpdateErr = res.error;
  } catch (err) {
    authUpdateErr = {
      message: err instanceof Error ? err.message : "unknown auth error",
    };
  }

  if (authUpdateErr) {
    deps.logEvent?.("error", "admin_auth_ban_update_failed", {
      actorId,
      targetUserId,
      action,
    });
    return {
      ok: false,
      status: 500,
      code: "AUTH_UPDATE_FAILED",
      message: `更新认证封禁状态失败，未变更账号状态与审计记录：${authUpdateErr.message}`,
    };
  }

  // Step 2: Atomically update user_profiles + insert admin_audit_logs in Postgres
  let rpcResult: AdminStatusRpcResult | null = null;
  let rpcError: { message: string } | null = null;
  try {
    const res = await deps.commitStatusWithAuditRpc({
      actorId,
      actorEmail,
      targetUserId,
      action,
      reason: cleanReason,
    });
    rpcResult = res.data;
    rpcError = res.error;
  } catch (err) {
    rpcError = {
      message: err instanceof Error ? err.message : "unknown rpc error",
    };
  }

  const rollbackAuthBan = async (): Promise<boolean> => {
    if (prevBan === nextBan) return true;
    try {
      const { error: rollbackErr } = await deps.updateAuthBan(targetUserId, prevBan);
      return !rollbackErr;
    } catch {
      return false;
    }
  };

  if (rpcError || !rpcResult) {
    const compensated = await rollbackAuthBan();
    deps.logEvent?.("error", "admin_status_audit_commit_failed", {
      actorId,
      targetUserId,
      action,
      compensated,
    });
    if (!compensated) {
      return {
        ok: false,
        status: 500,
        code: "STATUS_COMPENSATION_FAILED",
        message:
          "数据库状态与审计写入失败，且认证状态回滚未完成，请立即重试同一操作以恢复一致状态。",
        compensated: false,
      };
    }
    return {
      ok: false,
      status: 500,
      code: "STATUS_AUDIT_COMMIT_FAILED",
      message: "更新账号状态与审计记录失败，已自动回滚认证状态，请稍后重试。",
      compensated: true,
    };
  }

  if (rpcResult.outcome === "cannot_modify_self") {
    await rollbackAuthBan();
    return {
      ok: false,
      status: 400,
      code: "CANNOT_MODIFY_SELF",
      message: "不允许停用或修改当前管理员自身账号。",
    };
  }

  if (rpcResult.outcome === "forbidden") {
    await rollbackAuthBan();
    return {
      ok: false,
      status: 403,
      code: "FORBIDDEN",
      message: "无权执行管理员操作，当前管理员身份无效或已停用。",
    };
  }

  if (rpcResult.outcome === "not_found") {
    await rollbackAuthBan();
    return {
      ok: false,
      status: 404,
      code: "USER_NOT_FOUND",
      message: "目标用户不存在。",
    };
  }

  if (rpcResult.outcome === "cannot_modify_admin") {
    await rollbackAuthBan();
    return {
      ok: false,
      status: 403,
      code: "CANNOT_MODIFY_ADMIN",
      message: "后台仅允许停用或恢复普通账号，不能修改管理员账号状态。",
    };
  }

  if (rpcResult.outcome === "no_change") {
    deps.logEvent?.("info", "admin_user_status_idempotent_sync", {
      actorId,
      targetUserId,
      action,
      status: rpcResult.user.status,
    });
    return {
      ok: true,
      status: 200,
      changed: false,
      user: rpcResult.user,
      audit: null,
    };
  }

  deps.logEvent?.("info", "admin_user_status_updated", {
    actorId,
    targetUserId,
    action,
    nextStatus: rpcResult.user.status,
    auditId: rpcResult.audit.id,
  });

  return {
    ok: true,
    status: 200,
    changed: true,
    user: rpcResult.user,
    audit: rpcResult.audit,
  };
}
