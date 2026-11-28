import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseServerFetch } from "@/lib/supabase/resilient-fetch";

/**
 * Server-only privileged Supabase client using SUPABASE_SECRET_KEY.
 * MUST ONLY be invoked inside server routes / Server Components after
 * verifying user identity and admin authorization. Never imported in client code.
 */
export function getSupabaseAdminClient(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error("SECURITY_VIOLATION: Admin client cannot be initialized in browser.");
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const secretKey =
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !secretKey) {
    throw new Error(
      "服务端缺少 SUPABASE_SECRET_KEY 配置，无法执行管理员或受控账号校验操作。"
    );
  }

  return createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: supabaseServerFetch,
    },
  });
}

export function hasSupabaseAdminKey(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      (process.env.SUPABASE_SECRET_KEY?.trim() ||
        process.env.SUPABASE_SERVICE_ROLE_KEY?.trim())
  );
}
