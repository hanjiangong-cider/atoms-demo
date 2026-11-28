import { createServerClient } from "@supabase/ssr";
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { supabaseServerFetch } from "@/lib/supabase/resilient-fetch";
import { extractSessionIdFromAccessToken } from "@/lib/auth/recovery-cookie";

export function getSupabasePublicConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error(
      "缺少 NEXT_PUBLIC_SUPABASE_URL 或 NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY 环境变量。"
    );
  }
  return { url, key };
}

export async function createSupabaseServerClient(): Promise<SupabaseClient> {
  const { url, key } = getSupabasePublicConfig();
  const cookieStore = await cookies();

  return createServerClient(url, key, {
    global: {
      fetch: supabaseServerFetch,
    },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => {
            cookieStore.set(name, value, options);
          });
        } catch {
          // Server Component renders cannot set cookies directly; Route Handlers & middleware handle refresh.
        }
      },
    },
  });
}

function isBannedAuthError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const combined = `${error.code ?? ""} ${error.message ?? ""}`.toLowerCase();
  return combined.includes("user_banned") || combined.includes("banned");
}

/**
 * Resolves the verified Supabase user (and exact auth `session_id`) from either Bearer token
 * or SSR session cookies. Always verifies identity via `auth.getUser()` against Supabase Auth.
 */
export async function getAuthenticatedSupabase(request?: Request): Promise<{
  supabase: SupabaseClient;
  user: User | null;
  sessionId: string | null;
  banned?: boolean;
}> {
  const authHeader = request?.headers.get("authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    const { url, key } = getSupabasePublicConfig();
    const supabase = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
      global: {
        fetch: supabaseServerFetch,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) {
      return { supabase, user: null, sessionId: null, banned: isBannedAuthError(error) };
    }
    return {
      supabase,
      user: data.user,
      sessionId: extractSessionIdFromAccessToken(token),
    };
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    return { supabase, user: null, sessionId: null, banned: isBannedAuthError(error) };
  }

  const {
    data: { session },
  } = await supabase.auth.getSession();

  return {
    supabase,
    user: data.user,
    sessionId: extractSessionIdFromAccessToken(session?.access_token),
  };
}
