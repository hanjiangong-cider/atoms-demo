import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authErrorResponse,
  getActiveAuthenticatedContext,
} from "@/lib/auth/server-auth";
import { getSupabaseAdminClient, hasSupabaseAdminKey } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const checkEmailSchema = z.object({
  email: z.string().trim().email("请输入有效的电子邮箱地址。"),
});

/**
 * Checks whether a target email already belongs to another registered account
 * using exact case-insensitive equality (never SQL LIKE/ILIKE wildcard patterns)
 * before an anonymous visitor attempts in-place upgrade.
 * Prevents silent merge/overwrite and prompts the user to sign in instead.
 */
export async function POST(request: Request) {
  const auth = await getActiveAuthenticatedContext(request);
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  const body = await request.json().catch(() => null);
  const parsed = checkEmailSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { code: "INVALID_EMAIL", message: "邮箱格式不正确，请输入有效的电子邮箱地址。" },
      { status: 400 }
    );
  }

  const normalizedEmail = parsed.data.email.toLowerCase();

  if (hasSupabaseAdminKey()) {
    const admin = getSupabaseAdminClient();
    const { data: exists, error } = await admin.rpc("is_email_registered_by_other", {
      p_email: normalizedEmail,
      p_current_uid: auth.user.id,
    });

    if (error) {
      return NextResponse.json(
        { code: "INTERNAL_ERROR", message: "校验邮箱可用性失败，请稍后重试。" },
        { status: 500 }
      );
    }

    if (exists === true) {
      return NextResponse.json(
        {
          code: "EMAIL_ALREADY_REGISTERED",
          available: false,
          message:
            "该邮箱已注册账号，请直接登录已有账号（系统不会自动合并或覆盖当前访客项目）。",
        },
        { status: 409 }
      );
    }
  }

  return NextResponse.json({ available: true });
}
