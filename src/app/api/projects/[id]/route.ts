import { NextResponse } from "next/server";
import {
  authErrorResponse,
  getActiveAuthenticatedContext,
} from "@/lib/auth/server-auth";
import { getProjectDetail } from "@/lib/db/projects";

export const runtime = "nodejs";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await getActiveAuthenticatedContext(request);
    if (!auth.ok) {
      return authErrorResponse(auth);
    }

    const { id } = await context.params;
    if (!UUID_REGEX.test(id)) {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    const detail = await getProjectDetail(auth.supabase, id, auth.user.id);
    if (!detail) {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    return NextResponse.json(detail);
  } catch (err) {
    const message = err instanceof Error ? err.message : "读取项目详情失败";
    return NextResponse.json({ code: "INTERNAL_ERROR", message }, { status: 500 });
  }
}
