import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireAdminContext } from "@/lib/auth/server-auth";
import { logSafeServerEvent } from "@/lib/agent/errors";
import type { UserProfileRecord } from "@/lib/types";

export const runtime = "nodejs";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const statusActionSchema = z.object({
  action: z.enum(["disable", "restore"]),
  reason: z.string().trim().max(300).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const adminAuth = await requireAdminContext(request);
  if (!adminAuth.ok) {
    return authErrorResponse(adminAuth);
  }

  const { id: targetUserId } = await context.params;
  if (!UUID_REGEX.test(targetUserId)) {
    return NextResponse.json(
      { code: "USER_NOT_FOUND", message: "目标用户不存在。" },
      { status: 404 }
    );
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = statusActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "INVALID_PAYLOAD", message: "操作参数不正确，仅支持 disable 或 restore。" },
      { status: 400 }
    );
  }

  const { action, reason } = parsed.data;
  const { adminClient, adminUser, adminProfile } = adminAuth;

  if (targetUserId === adminUser.id) {
    return NextResponse.json(
      { code: "CANNOT_MODIFY_SELF", message: "不允许停用或修改当前管理员自身账号。" },
      { status: 400 }
    );
  }

  const { data: targetProfile, error: lookupErr } = await adminClient
    .from("user_profiles")
    .select("*")
    .eq("id", targetUserId)
    .maybeSingle();

  if (lookupErr) {
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "查询目标账号失败。" },
      { status: 500 }
    );
  }

  if (!targetProfile) {
    return NextResponse.json(
      { code: "USER_NOT_FOUND", message: "目标用户不存在。" },
      { status: 404 }
    );
  }

  const target = targetProfile as UserProfileRecord;
  if (target.role === "admin") {
    return NextResponse.json(
      { code: "CANNOT_MODIFY_ADMIN", message: "后台仅允许停用或恢复普通账号，不能修改管理员账号状态。" },
      { status: 403 }
    );
  }

  // Update Supabase Auth ban status so login/token refresh is immediately enforced at Auth layer too
  const banDuration = action === "disable" ? "876000h" : "none";
  const { error: authUpdateErr } = await adminClient.auth.admin.updateUserById(
    targetUserId,
    { ban_duration: banDuration }
  );

  if (authUpdateErr) {
    return NextResponse.json(
      { code: "AUTH_UPDATE_FAILED", message: `更新认证状态失败：${authUpdateErr.message}` },
      { status: 500 }
    );
  }

  const nextStatus = action === "disable" ? "disabled" : "active";
  const nowIso = new Date().toISOString();

  const { data: updatedProfile, error: profileUpdateErr } = await adminClient
    .from("user_profiles")
    .update({
      status: nextStatus,
      disabled_at: action === "disable" ? nowIso : null,
      disabled_by: action === "disable" ? adminUser.id : null,
      disabled_reason: action === "disable" ? reason || null : null,
      updated_at: nowIso,
    })
    .eq("id", targetUserId)
    .select("*")
    .single();

  if (profileUpdateErr) {
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "更新用户状态记录失败。" },
      { status: 500 }
    );
  }

  const auditAction = action === "disable" ? "disable_user" : "restore_user";
  const { data: auditRecord, error: auditErr } = await adminClient
    .from("admin_audit_logs")
    .insert({
      actor_id: adminUser.id,
      actor_email: adminProfile.email ?? adminUser.email ?? null,
      target_user_id: targetUserId,
      target_email: target.email,
      action: auditAction,
      reason: reason || null,
      metadata: {
        previous_status: target.status,
        next_status: nextStatus,
      },
    })
    .select("*")
    .single();

  if (auditErr) {
    logSafeServerEvent("error", "admin_audit_insert_failed", {
      actorId: adminUser.id,
      targetUserId,
      action: auditAction,
    });
  }

  logSafeServerEvent("info", "admin_user_status_updated", {
    actorId: adminUser.id,
    targetUserId,
    action: auditAction,
    nextStatus,
  });

  return NextResponse.json({
    user: updatedProfile as UserProfileRecord,
    audit: auditRecord ?? null,
  });
}
