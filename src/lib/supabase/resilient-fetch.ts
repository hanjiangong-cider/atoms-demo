/**
 * Wraps fetch for server-side Supabase calls to recover from transient
 * Node.js undici socket resets / stalled proxy sockets on safe requests.
 */
export async function supabaseServerFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const urlStr =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  // Safe to retry on thrown network drop/timeout: GET/HEAD, auth getUser, and our idempotent RPCs
  const isSafeRetry =
    method === "GET" ||
    method === "HEAD" ||
    urlStr.includes("/auth/v1/user") ||
    urlStr.includes("/rpc/start_generation_run") ||
    urlStr.includes("/rpc/commit_generation_version") ||
    urlStr.includes("/rpc/reclaim_stale_project_runs") ||
    urlStr.includes("/rpc/is_email_registered_by_other");

  const maxAttempts = isSafeRetry ? 3 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const signal = init?.signal
        ? AbortSignal.any([init.signal, controller.signal])
        : controller.signal;
      return await fetch(input, {
        ...init,
        signal,
      });
    } catch (err) {
      lastError = err;
      if (init?.signal?.aborted || attempt + 1 >= maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}
