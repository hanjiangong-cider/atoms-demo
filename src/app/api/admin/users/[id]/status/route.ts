import { NextResponse } from "next/server";
import { z } from "zod";
import { authErrorResponse, requireAdminContext } from "@/lib/auth/server-auth";
import {
  executeAdminUserStatusChange,
  type AdminStatusRpcResult,
} from "@/lib/admin/user-status-service";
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

  const outcome = await executeAdminUserStatusChange(
    {
      getTargetProfile: async (uid) => {
        const { data, error } = await adminClient
          .from("user_profiles")
          .select("*")
          .eq("id", uid)
          .maybeSingle();
        return {
          data: (data as UserProfileRecord | null) ?? null,
          error: error ? { message: error.message } : null,
        };
      },
      updateAuthBan: async (uid, banDuration) => {
        const { error } = await adminClient.auth.admin.updateUserById(uid, {
          ban_duration: banDuration,
        });
        return { error: error ? { message: error.message } : null };
      },
      commitStatusWithAuditRpc: async (params) => {
        const { data, error } = await adminClient.rpc(
          "admin_set_user_status_with_audit",
          {
            p_actor_id: params.actorId,
            p_actor_email: params.actorEmail,
            p_target_user_id: params.targetUserId,
            p_action: params.action,
            p_reason: params.reason,
          }
        );
        return {
          data: (data as AdminStatusRpcResult | null) ?? null,
          error: error ? { message: error.message } : null,
        };
      },
      logEvent: logSafeServerEvent,
    },
    {
      actorId: adminUser.id,
      actorEmail: adminProfile.email ?? adminUser.email ?? null,
      targetUserId,
      action,
      reason,
    }
  );

  if (!outcome.ok) {
    return NextResponse.json(
      {
        code: outcome.code,
        message: outcome.message,
        ...(typeof outcome.compensated === "boolean"
          ? { compensated: outcome.compensated }
          : {}),
      },
      { status: outcome.status }
    );
  }

  return NextResponse.json({
    changed: outcome.changed,
    user: outcome.user,
    audit: outcome.audit,
  });
}
