import { NextResponse } from "next/server";
import { authErrorResponse, getActiveAuthenticatedContext } from "@/lib/auth/server-auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await getActiveAuthenticatedContext(request);
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  return NextResponse.json({
    account: auth.account,
  });
}
