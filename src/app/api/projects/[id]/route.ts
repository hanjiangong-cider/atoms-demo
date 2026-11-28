import { NextResponse } from "next/server";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import { getProjectDetail } from "@/lib/db/projects";

export const runtime = "nodejs";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { supabase, user } = await getAuthenticatedSupabase(request);
    if (!user) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "请先建立访客会话。" },
        { status: 401 }
      );
    }

    const { id } = await context.params;
    if (!UUID_REGEX.test(id)) {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    const detail = await getProjectDetail(supabase, id, user.id);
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
