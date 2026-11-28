const ALLOWED_PATH_PREFIXES = [
  "/",
  "/admin",
  "/auth/reset-password",
  "/auth/verify",
];

const DEFAULT_ALLOWED_ORIGINS = [
  "https://atoms-demo-eta-virid.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3100",
];

/**
 * Strictly validates an internal post-auth redirect path.
 * Prevents open redirects via protocol-relative URLs (//evil.com), backslashes,
 * absolute URLs, or control characters.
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

  // Reject scheme-like patterns even inside path
  try {
    const parsed = new URL(trimmed, "https://atoms-demo.invalid");
    if (parsed.origin !== "https://atoms-demo.invalid") {
      return "/";
    }
    const pathname = parsed.pathname;
    const isAllowedPrefix = ALLOWED_PATH_PREFIXES.some(
      (prefix) => pathname === prefix || (prefix !== "/" && pathname.startsWith(`${prefix}/`))
    );
    if (!isAllowedPrefix) {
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

    const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
    if (configuredAppUrl) {
      try {
        if (new URL(configuredAppUrl).origin === u.origin) {
          return true;
        }
      } catch {
        // Ignore malformed NEXT_PUBLIC_APP_URL
      }
    }

    const vercelUrl = process.env.VERCEL_URL?.trim();
    if (vercelUrl) {
      const normalizedVercel = vercelUrl.startsWith("http")
        ? vercelUrl
        : `https://${vercelUrl}`;
      try {
        if (new URL(normalizedVercel).origin === u.origin) {
          return true;
        }
      } catch {
        // Ignore
      }
    }

    if (DEFAULT_ALLOWED_ORIGINS.includes(u.origin)) {
      return true;
    }

    // Allow preview deployments of atoms-demo on vercel.app over HTTPS
    if (
      u.protocol === "https:" &&
      /^atoms-demo(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(u.hostname)
    ) {
      return true;
    }

    // Allow local dev/test loopback origins on arbitrary ports
    if (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1")
    ) {
      return true;
    }

    return false;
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
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured && isAllowedOrigin(configured)) {
    return new URL(configured).origin;
  }
  return "https://atoms-demo-eta-virid.vercel.app";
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
