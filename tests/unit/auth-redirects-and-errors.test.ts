import { afterEach, describe, expect, it } from "vitest";
import {
  buildAuthCallbackUrl,
  isAllowedOrigin,
  sanitizeNextPath,
} from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

const ORIGINAL_ENV = {
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  VERCEL_URL: process.env.VERCEL_URL,
  NEXT_PUBLIC_VERCEL_URL: process.env.NEXT_PUBLIC_VERCEL_URL,
  ALLOWED_AUTH_ORIGINS: process.env.ALLOWED_AUTH_ORIGINS,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe("Auth callback redirect allowlist & error localization", () => {
  it("allows only exact safe in-app next paths and blocks open redirects", () => {
    expect(sanitizeNextPath("/")).toBe("/");
    expect(sanitizeNextPath("/admin")).toBe("/admin");
    expect(sanitizeNextPath("/auth/reset-password")).toBe("/auth/reset-password");
    expect(sanitizeNextPath("/auth/verify?status=error")).toBe(
      "/auth/verify?status=error"
    );
    expect(sanitizeNextPath("/?upgrade=set-password")).toBe("/?upgrade=set-password");

    // Open redirect, injection, and unapproved subpaths must all fall back to "/"
    expect(sanitizeNextPath("//evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("https://evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("/\\evil.example")).toBe("/");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/");
    expect(sanitizeNextPath("/admin\r\nLocation: https://evil.example")).toBe("/");
    expect(sanitizeNextPath("/admin/nested/path")).toBe("/");
    expect(sanitizeNextPath("/unknown-external-path")).toBe("/");
  });

  it("enforces explicit trusted origins without wildcard Vercel or arbitrary localhost ports", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.VERCEL_URL;
    delete process.env.NEXT_PUBLIC_VERCEL_URL;
    delete process.env.ALLOWED_AUTH_ORIGINS;

    expect(isAllowedOrigin("https://atoms-demo-eta-virid.vercel.app")).toBe(true);
    expect(isAllowedOrigin("http://localhost:3000")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:3000")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:3100")).toBe(true);

    // Must REJECT arbitrary atoms-demo-*.vercel.app lookalikes and arbitrary localhost ports
    expect(isAllowedOrigin("https://atoms-demo-evil-attacker.vercel.app")).toBe(false);
    expect(isAllowedOrigin("https://atoms-demo-abc123-other.vercel.app")).toBe(false);
    expect(isAllowedOrigin("http://localhost:9999")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:8080")).toBe(false);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin("http://atoms-demo-eta-virid.vercel.app")).toBe(false);
    expect(isAllowedOrigin("javascript:alert(1)")).toBe(false);

    // Explicit deployment VERCEL_URL and ALLOWED_AUTH_ORIGINS are accepted strictly by exact match
    process.env.VERCEL_URL = "atoms-demo-preview123-cider5.vercel.app";
    process.env.ALLOWED_AUTH_ORIGINS = "https://staging.atoms-demo.dev";
    expect(isAllowedOrigin("https://atoms-demo-preview123-cider5.vercel.app")).toBe(true);
    expect(isAllowedOrigin("https://staging.atoms-demo.dev")).toBe(true);
    expect(isAllowedOrigin("https://atoms-demo-other-cider5.vercel.app")).toBe(false);

    expect(
      buildAuthCallbackUrl("https://evil.example", "//evil.example/steal")
    ).toBe("https://atoms-demo-eta-virid.vercel.app/auth/callback");
  });

  it("maps auth error codes into clear Chinese messages", () => {
    expect(formatAuthErrorZh({ code: "otp_expired", message: "expired" })).toContain(
      "失效或已使用"
    );
    expect(formatAuthErrorZh({ code: "email_not_confirmed" })).toContain("尚未完成验证");
    expect(formatAuthErrorZh({ code: "EMAIL_ALREADY_REGISTERED" })).toContain(
      "已注册账号"
    );
    expect(formatAuthErrorZh({ code: "email_exists" })).toContain("已注册账号");
    expect(formatAuthErrorZh({ code: "ACCOUNT_DISABLED" })).toContain("停用");
    expect(formatAuthErrorZh({ code: "over_email_send_rate_limit" })).toContain("频繁");
  });
});
