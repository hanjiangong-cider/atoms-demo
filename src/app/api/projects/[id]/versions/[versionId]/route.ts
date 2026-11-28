import { NextResponse } from "next/server";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import { getProjectVersion } from "@/lib/db/projects";

export const runtime = "nodejs";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; versionId: string }> }
) {
  try {
    const { supabase, user } = await getAuthenticatedSupabase(request);
    if (!user) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "请先建立访客会话。" },
        { status: 401 }
      );
    }

    const { id, versionId } = await context.params;
    if (!UUID_REGEX.test(id) || !UUID_REGEX.test(versionId)) {
      return NextResponse.json(
        { code: "VERSION_NOT_FOUND", message: "版本不存在或无权访问。" },
        { status: 404 }
      );
    }

    const version = await getProjectVersion(supabase, id, versionId);
    if (!version) {
      return NextResponse.json(
        { code: "VERSION_NOT_FOUND", message: "版本不存在或无权访问。" },
        { status: 404 }
      );
    }

    return NextResponse.json({ version });
  } catch (err) {
    const message = err instanceof Error ? err.message : "读取版本快照失败";
    return NextResponse.json({ code: "INTERNAL_ERROR", message }, { status: 500 });
  }
}
