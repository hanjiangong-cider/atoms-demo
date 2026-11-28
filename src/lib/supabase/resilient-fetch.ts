/**
 * Wraps fetch for server-side Supabase calls to recover from transient
 * Node.js undici socket resets (e.g. ECONNRESET / UND_ERR_SOCKET) on safe requests.
 */
export async function supabaseServerFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  // Safe to retry on thrown network drop: GET/HEAD, auth getUser, and our idempotent RPCs
  const isSafeRetry =
    method === "GET" ||
    method === "HEAD" ||
    urlStr.includes("/auth/v1/user") ||
    urlStr.includes("/rpc/start_generation_run") ||
    urlStr.includes("/rpc/commit_generation_version") ||
    urlStr.includes("/rpc/reclaim_stale_project_runs");

  const maxAttempts = isSafeRetry ? 3 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        return await fetch(input, {
          ...init,
          signal: init?.signal ?? controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      lastError = err;
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }

  throw lastError;
}
