import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedSupabase } from "@/lib/supabase/server";
import {
  createProjectWithInitialVersion,
  getUserQuota,
  listProjectsForUser,
} from "@/lib/db/projects";
import { deriveProjectNameFromPrompt } from "@/lib/utils";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";

export const runtime = "nodejs";

const createProjectSchema = z.object({
  name: z.string().trim().max(120).optional(),
  prompt: z.string().trim().max(4000).optional(),
});

export async function GET(request: Request) {
  try {
    const { supabase, user } = await getAuthenticatedSupabase(request);
    if (!user) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "请先建立访客会话。" },
        { status: 401 }
      );
    }

    const [projects, quota] = await Promise.all([
      listProjectsForUser(supabase),
      getUserQuota(supabase, user.id),
    ]);

    return NextResponse.json({
      userId: user.id,
      isAnonymous: Boolean(user.is_anonymous),
      projects,
      quota,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "读取项目列表失败";
    return NextResponse.json({ code: "INTERNAL_ERROR", message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, user } = await getAuthenticatedSupabase(request);
    if (!user) {
      return NextResponse.json(
        { code: "UNAUTHORIZED", message: "请先建立访客会话。" },
        { status: 401 }
      );
    }

    const rawBody = await request.json().catch(() => ({}));
    const parsed = createProjectSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { code: "INVALID_PAYLOAD", message: "创建项目参数格式不正确。" },
        { status: 400 }
      );
    }

    const derivedName =
      parsed.data.name && parsed.data.name.length > 0
        ? parsed.data.name
        : parsed.data.prompt && parsed.data.prompt.length > 0
          ? deriveProjectNameFromPrompt(parsed.data.prompt)
          : "未命名应用";

    const created = await createProjectWithInitialVersion(
      supabase,
      derivedName,
      INITIAL_EDITABLE_FILES
    );

    const quota = await getUserQuota(supabase, user.id);

    return NextResponse.json(
      {
        project: created.project,
        version: created.version,
        quota,
      },
      { status: 201 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "创建项目失败";
    return NextResponse.json({ code: "INTERNAL_ERROR", message }, { status: 500 });
  }
}
