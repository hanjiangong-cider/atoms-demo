import { NextResponse } from "next/server";
import { authErrorResponse, requireAdminContext } from "@/lib/auth/server-auth";
import type { UserProfileRecord } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const adminAuth = await requireAdminContext(request);
  if (!adminAuth.ok) {
    return authErrorResponse(adminAuth);
  }

  const url = new URL(request.url);
  const query = (url.searchParams.get("q") || "").trim();
  const pageRaw = Number.parseInt(url.searchParams.get("page") || "1", 10);
  const pageSizeRaw = Number.parseInt(url.searchParams.get("pageSize") || "20", 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize =
    Number.isFinite(pageSizeRaw) && pageSizeRaw >= 1 && pageSizeRaw <= 50
      ? pageSizeRaw
      : 20;

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let req = adminAuth.adminClient
    .from("user_profiles")
    .select("*", { count: "exact" })
    .order("created_at", { ascending: false });

  if (query.length > 0) {
    // Escape LIKE wildcards while supporting substring email search
    const escaped = query.replace(/[%_\\]/g, (ch) => `\\${ch}`);
    req = req.ilike("email", `%${escaped}%`);
  }

  const { data, count, error } = await req.range(from, to);

  if (error) {
    return NextResponse.json(
      { code: "INTERNAL_ERROR", message: "读取用户列表失败。" },
      { status: 500 }
    );
  }

  const total = typeof count === "number" ? count : 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return NextResponse.json({
    users: (data ?? []) as UserProfileRecord[],
    total,
    page,
    pageSize,
    totalPages,
  });
}
