import type { AdminAuditLogRecord, UserProfileRecord } from "@/lib/types";

export type AdminStatusAction = "disable" | "restore";

export type BeginStatusOpRpcResult =
  | { outcome: "cannot_modify_self" }
  | { outcome: "forbidden" }
  | { outcome: "not_found" }
  | { outcome: "cannot_modify_admin" }
  | { outcome: "in_progress"; current_status: "active" | "disabled"; status_version: number }
  | {
      outcome: "acquired";
      op_token: string;
      current_status: "active" | "disabled";
      status_version: number;
      user: UserProfileRecord;
    };

export type CommitStatusRpcResult =
  | { outcome: "cannot_modify_self" }
  | { outcome: "forbidden" }
  | { outcome: "not_found" }
  | { outcome: "cannot_modify_admin"; current_status?: "active" | "disabled" }
  | {
      outcome: "lease_lost";
      current_status: "active" | "disabled";
      status_version: number;
      auth_sync_status: "synced" | "pending";
    }
  | { outcome: "no_change"; user: UserProfileRecord; audit: null }
  | { outcome: "updated"; user: UserProfileRecord; audit: AdminAuditLogRecord };

export type InspectLeaseRpcResult =
  | { outcome: "not_found"; owns_lease: false }
  | {
      outcome: "ok";
      owns_lease: boolean;
      current_status: "active" | "disabled";
      status_version: number;
      auth_sync_status: "synced" | "pending";
    };

export interface AdminUserStatusDeps {
  beginStatusOp: (params: {
    actorId: string;
    targetUserId: string;
    action: AdminStatusAction;
    leaseSeconds?: number;
  }) => Promise<{ data: BeginStatusOpRpcResult | null; error: { message: string } | null }>;
  updateAuthBan: (
    targetUserId: string,
    banDuration: "876000h" | "none"
  ) => Promise<{ error: { message: string } | null }>;
  commitStatusWithAudit: (params: {
    actorId: string;
    actorEmail: string | null;
    targetUserId: string;
    opToken: string;
    action: AdminStatusAction;
    reason: string | null;
  }) => Promise<{ data: CommitStatusRpcResult | null; error: { message: string } | null }>;
  inspectStatusLease: (params: {
    targetUserId: string;
    opToken: string;
  }) => Promise<{ data: InspectLeaseRpcResult | null; error: { message: string } | null }>;
  releaseStatusLease: (params: {
    targetUserId: string;
    opToken: string;
    authSynced: boolean;
  }) => Promise<{ data: { released: boolean } | null; error: { message: string } | null }>;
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
  leaseSeconds?: number;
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
      status: 400 | 403 | 404 | 409 | 500;
      code:
        | "CANNOT_MODIFY_SELF"
        | "USER_NOT_FOUND"
        | "CANNOT_MODIFY_ADMIN"
        | "FORBIDDEN"
        | "OPERATION_IN_PROGRESS"
        | "CONCURRENT_MODIFICATION"
        | "AUTH_UPDATE_FAILED"
        | "STATUS_AUDIT_COMMIT_FAILED"
        | "STATUS_COMPENSATION_FAILED"
        | "STATUS_COMMIT_UNCERTAIN"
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
 * Coordinates Supabase Auth ban status with Postgres user_profiles + admin_audit_logs
 * across multiple server instances using a Postgres-held distributed per-user lease,
 * monotonic fencing token (`op_token`), and authoritative-DB reconciliation.
 *
 * Cross-instance consistency invariants:
 * 1. Only the holder of the active Postgres lease (`status_lock_token`) mutates Auth ban
 *    for a given user; overlapping cross-instance disable/restore calls receive HTTP 409
 *    before touching Supabase Auth.
 * 2. Commit (`admin_commit_user_status_with_audit`) atomically updates `user_profiles`,
 *    inserts `admin_audit_logs`, marks `auth_sync_status = 'synced'`, and releases the lease
 *    ONLY if `op_token` is still the active lease owner.
 * 3. On any failure or uncertain transport error, reconciliation NEVER uses a stale pre-read
 *    status: it first inspects Postgres (`admin_inspect_user_status_lease`) under `FOR UPDATE`.
 *    ONLY if this request STILL owns the lease does it reconcile Supabase Auth to the current
 *    authoritative DB status and release the lease. If the lease was lost or the commit already
 *    landed, it never overwrites a newer operation's Auth state.
 * 4. Whenever HTTP 200 is returned, Supabase Auth ban state, `user_profiles.status`, and
 *    `admin_audit_logs` are guaranteed consistent.
 */
export async function executeAdminUserStatusChange(
  deps: AdminUserStatusDeps,
  input: AdminUserStatusInput
): Promise<AdminUserStatusOutcome> {
  const { actorId, actorEmail, targetUserId, action, leaseSeconds } = input;
  const cleanReason = input.reason?.trim() ? input.reason.trim().slice(0, 300) : null;

  if (targetUserId === actorId) {
    return {
      ok: false,
      status: 400,
      code: "CANNOT_MODIFY_SELF",
      message: "不允许停用或修改当前管理员自身账号。",
    };
  }

  // Step 1: Acquire exclusive cross-instance lease on target user row in Postgres
  let beginData: BeginStatusOpRpcResult | null = null;
  let beginErr: { message: string } | null = null;
  try {
    const res = await deps.beginStatusOp({
      actorId,
      targetUserId,
      action,
      leaseSeconds,
    });
    beginData = res.data;
    beginErr = res.error;
  } catch (err) {
    beginErr = {
      message: err instanceof Error ? err.message : "unknown begin error",
    };
  }

  if (beginErr || !beginData) {
    return {
      ok: false,
      status: 500,
      code: "INTERNAL_ERROR",
      message: "无法获取账号状态操作锁，请稍后重试。",
    };
  }

  switch (beginData.outcome) {
    case "cannot_modify_self":
      return {
        ok: false,
        status: 400,
        code: "CANNOT_MODIFY_SELF",
        message: "不允许停用或修改当前管理员自身账号。",
      };
    case "forbidden":
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "无权执行管理员操作，当前管理员身份无效或已停用。",
      };
    case "not_found":
      return {
        ok: false,
        status: 404,
        code: "USER_NOT_FOUND",
        message: "目标用户不存在。",
      };
    case "cannot_modify_admin":
      return {
        ok: false,
        status: 403,
        code: "CANNOT_MODIFY_ADMIN",
        message: "后台仅允许停用或恢复普通账号，不能修改管理员账号状态。",
      };
    case "in_progress":
      return {
        ok: false,
        status: 409,
        code: "OPERATION_IN_PROGRESS",
        message: "该账号正在执行另一项状态变更，请稍后重试。",
      };
    case "acquired":
      break;
  }

  const opToken = beginData.op_token;
  const nextBan = banDurationForAction(action);

  /**
   * Authoritative, lease-fenced Auth reconciliation.
   * Reads the live DB state under FOR UPDATE; ONLY reconciles Auth if this exact `opToken`
   * still holds the active lease, preventing stale compensations from clobbering newer operations.
   */
  const reconcileIfStillLeaseOwner = async (): Promise<{
    ownsLease: boolean;
    authSynced: boolean;
    inspectFailed: boolean;
  }> => {
    let inspectData: InspectLeaseRpcResult | null = null;
    let inspectErr: { message: string } | null = null;
    try {
      const res = await deps.inspectStatusLease({ targetUserId, opToken });
      inspectData = res.data;
      inspectErr = res.error;
    } catch (err) {
      inspectErr = {
        message: err instanceof Error ? err.message : "inspect error",
      };
    }

    if (inspectErr || !inspectData || inspectData.outcome !== "ok") {
      return { ownsLease: false, authSynced: false, inspectFailed: true };
    }

    if (!inspectData.owns_lease) {
      // Either commit actually succeeded before a transport drop, or a newer lease took over.
      // Never overwrite Supabase Auth with a stale value!
      return { ownsLease: false, authSynced: inspectData.auth_sync_status === "synced", inspectFailed: false };
    }

    const authoritativeBan = banDurationForStatus(inspectData.current_status);
    let authSynced = false;
    try {
      const { error: reconcileErr } = await deps.updateAuthBan(targetUserId, authoritativeBan);
      authSynced = !reconcileErr;
    } catch {
      authSynced = false;
    }

    try {
      await deps.releaseStatusLease({ targetUserId, opToken, authSynced });
    } catch {
      // Lease will auto-expire shortly; auth_sync_status remains 'pending' until repaired
    }

    return { ownsLease: true, authSynced, inspectFailed: false };
  };

  // Step 2: Update Supabase Auth ban under exclusive lease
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
    const rec = await reconcileIfStillLeaseOwner();
    deps.logEvent?.("error", "admin_auth_ban_update_failed", {
      actorId,
      targetUserId,
      action,
      ownsLease: rec.ownsLease,
      authSynced: rec.authSynced,
    });
    return {
      ok: false,
      status: 500,
      code: "AUTH_UPDATE_FAILED",
      message: rec.authSynced
        ? `更新认证封禁状态失败，已校验认证与数据库状态一致：${authUpdateErr.message}`
        : `更新认证封禁状态失败，请重试同一操作以完成状态同步：${authUpdateErr.message}`,
      compensated: rec.authSynced,
    };
  }

  // Step 3: Fenced atomic commit of user_profiles + admin_audit_logs + lease release
  let commitData: CommitStatusRpcResult | null = null;
  let commitErr: { message: string } | null = null;
  try {
    const res = await deps.commitStatusWithAudit({
      actorId,
      actorEmail,
      targetUserId,
      opToken,
      action,
      reason: cleanReason,
    });
    commitData = res.data;
    commitErr = res.error;
  } catch (err) {
    commitErr = {
      message: err instanceof Error ? err.message : "unknown commit error",
    };
  }

  if (commitErr || !commitData) {
    const rec = await reconcileIfStillLeaseOwner();
    deps.logEvent?.("error", "admin_status_audit_commit_failed", {
      actorId,
      targetUserId,
      action,
      ownsLease: rec.ownsLease,
      authSynced: rec.authSynced,
      inspectFailed: rec.inspectFailed,
    });

    if (rec.inspectFailed) {
      return {
        ok: false,
        status: 500,
        code: "STATUS_COMMIT_UNCERTAIN",
        message: "账号状态提交结果不确定，系统未执行旧状态回滚，请刷新确认后重试。",
        compensated: false,
      };
    }

    if (!rec.ownsLease) {
      // Do NOT treat as 200 and do NOT clobber newer committed state
      return {
        ok: false,
        status: 500,
        code: "STATUS_COMMIT_UNCERTAIN",
        message: "状态提交响应异常，当前操作租约已结束（可能已提交或被更新操作接管），请刷新列表核对最新状态。",
        compensated: false,
      };
    }

    if (!rec.authSynced) {
      return {
        ok: false,
        status: 500,
        code: "STATUS_COMPENSATION_FAILED",
        message: "数据库状态与审计写入失败，且认证状态对齐未完成，请立即重试同一操作以恢复一致状态。",
        compensated: false,
      };
    }

    return {
      ok: false,
      status: 500,
      code: "STATUS_AUDIT_COMMIT_FAILED",
      message: "更新账号状态与审计记录失败，已按数据库权威状态对齐认证状态，请稍后重试。",
      compensated: true,
    };
  }

  switch (commitData.outcome) {
    case "lease_lost":
      deps.logEvent?.("warn", "admin_status_lease_lost", {
        actorId,
        targetUserId,
        action,
      });
      return {
        ok: false,
        status: 409,
        code: "CONCURRENT_MODIFICATION",
        message: "该账号状态已被其他并发操作更新或操作租约已过期，请刷新后重试。",
      };
    case "cannot_modify_self": {
      await reconcileIfStillLeaseOwner();
      return {
        ok: false,
        status: 400,
        code: "CANNOT_MODIFY_SELF",
        message: "不允许停用或修改当前管理员自身账号。",
      };
    }
    case "forbidden": {
      await reconcileIfStillLeaseOwner();
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        message: "无权执行管理员操作，当前管理员身份无效或已停用。",
      };
    }
    case "not_found": {
      await reconcileIfStillLeaseOwner();
      return {
        ok: false,
        status: 404,
        code: "USER_NOT_FOUND",
        message: "目标用户不存在。",
      };
    }
    case "cannot_modify_admin": {
      // Lease was already released by commit RPC; target was promoted concurrently
      return {
        ok: false,
        status: 403,
        code: "CANNOT_MODIFY_ADMIN",
        message: "后台仅允许停用或恢复普通账号，不能修改管理员账号状态。",
      };
    }
    case "no_change":
      deps.logEvent?.("info", "admin_user_status_idempotent_sync", {
        actorId,
        targetUserId,
        action,
        status: commitData.user.status,
      });
      return {
        ok: true,
        status: 200,
        changed: false,
        user: commitData.user,
        audit: null,
      };
    case "updated":
      deps.logEvent?.("info", "admin_user_status_updated", {
        actorId,
        targetUserId,
        action,
        nextStatus: commitData.user.status,
        auditId: commitData.audit.id,
      });
      return {
        ok: true,
        status: 200,
        changed: true,
        user: commitData.user,
        audit: commitData.audit,
      };
  }
}
