const ALLOWED_EXACT_PATHS = new Set([
  "/",
  "/admin",
  "/auth/reset-password",
  "/auth/verify",
]);

export const PRODUCTION_ORIGIN = "https://atoms-demo-eta-virid.vercel.app";

const EXPLICIT_LOCAL_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3100",
];

function normalizeOriginCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (
      parsed.protocol === "http:" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "127.0.0.1"
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Returns the explicit, non-wildcard set of trusted origins for this deployment.
 */
export function getAllowedOrigins(): Set<string> {
  const origins = new Set<string>([PRODUCTION_ORIGIN, ...EXPLICIT_LOCAL_ORIGINS]);

  const configuredAppOrigin = normalizeOriginCandidate(process.env.NEXT_PUBLIC_APP_URL);
  if (configuredAppOrigin) {
    origins.add(configuredAppOrigin);
  }

  const serverVercelOrigin = normalizeOriginCandidate(process.env.VERCEL_URL);
  if (serverVercelOrigin) {
    origins.add(serverVercelOrigin);
  }

  const publicVercelOrigin = normalizeOriginCandidate(process.env.NEXT_PUBLIC_VERCEL_URL);
  if (publicVercelOrigin) {
    origins.add(publicVercelOrigin);
  }

  const extraOrigins = process.env.ALLOWED_AUTH_ORIGINS;
  if (extraOrigins) {
    for (const part of extraOrigins.split(",")) {
      const normalized = normalizeOriginCandidate(part);
      if (normalized) {
        origins.add(normalized);
      }
    }
  }

  return origins;
}

/**
 * Strictly validates an internal post-auth redirect path.
 * Prevents open redirects via protocol-relative URLs (//evil.com), backslashes,
 * absolute URLs, control characters, or unapproved routes.
 */
export function sanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || typeof rawNext !== "string") {
    return "/";
  }

  const trimmed = rawNext.trim();
  if (!trimmed.startsWith("/")) {
    return "/";
  }
  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\") ||
    /[\r\n\t\0]/.test(trimmed)
  ) {
    return "/";
  }

  try {
    const parsed = new URL(trimmed, "https://atoms-demo.invalid");
    if (parsed.origin !== "https://atoms-demo.invalid") {
      return "/";
    }
    if (!ALLOWED_EXACT_PATHS.has(parsed.pathname)) {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "/";
  }
}

export function isAllowedOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return false;
    }
    return getAllowedOrigins().has(u.origin);
  } catch {
    return false;
  }
}

export function resolveAllowedOriginFromRequest(request: Request): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const hostHeader = forwardedHost || request.headers.get("host")?.trim();
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();

  let fallbackProto = "https";
  try {
    fallbackProto = new URL(request.url).protocol.replace(":", "");
  } catch {
    fallbackProto = "https";
  }

  const proto =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : fallbackProto;

  if (hostHeader) {
    const candidate = `${proto}://${hostHeader}`;
    if (isAllowedOrigin(candidate)) {
      return new URL(candidate).origin;
    }
  }

  return resolveAllowedOrigin(request.url);
}

export function resolveAllowedOrigin(requestUrl: string): string {
  try {
    const u = new URL(requestUrl);
    if (isAllowedOrigin(u.origin)) {
      return u.origin;
    }
  } catch {
    // Fall through
  }
  const configured = normalizeOriginCandidate(process.env.NEXT_PUBLIC_APP_URL);
  if (configured && isAllowedOrigin(configured)) {
    return configured;
  }
  return PRODUCTION_ORIGIN;
}

export function buildAuthCallbackUrl(origin: string, nextPath = "/"): string {
  const safeOrigin = isAllowedOrigin(origin)
    ? new URL(origin).origin
    : resolveAllowedOrigin(origin);
  const safeNext = sanitizeNextPath(nextPath);
  const callback = new URL("/auth/callback", safeOrigin);
  if (safeNext !== "/") {
    callback.searchParams.set("next", safeNext);
  }
  return callback.toString();
}
