import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import { restoreProjectVersionRpc } from "@/lib/db/projects";

export const runtime = "nodejs";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const restoreSchema = z.object({
  targetVersionId: z.string().uuid("无效的目标版本 ID"),
});

export async function POST(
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

    const rawBody = await request.json().catch(() => ({}));
    const parsed = restoreSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "INVALID_PAYLOAD", message: "缺少有效的 targetVersionId。" },
        { status: 400 }
      );
    }

    const res = await restoreProjectVersionRpc(
      supabase,
      id,
      parsed.data.targetVersionId
    );

    if (res.outcome === "not_found") {
      return NextResponse.json(
        { code: "PROJECT_NOT_FOUND", message: "项目不存在或无权访问。" },
        { status: 404 }
      );
    }

    if (res.outcome === "busy") {
      return NextResponse.json(
        {
          code: "PROJECT_BUSY",
          message: "当前项目正在生成中，请等待任务完成后再执行版本恢复。",
        },
        { status: 409 }
      );
    }

    if (res.outcome === "version_not_found") {
      return NextResponse.json(
        { code: "VERSION_NOT_FOUND", message: "目标历史版本不存在。" },
        { status: 404 }
      );
    }

    return NextResponse.json({
      outcome: "restored",
      project: res.project,
      version: res.version,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "恢复版本失败";
    return NextResponse.json({ code: "INTERNAL_ERROR", message }, { status: 500 });
  }
}
