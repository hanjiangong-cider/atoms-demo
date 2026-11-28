import { describe, expect, it } from "vitest";
import {
  buildAuthCallbackUrl,
  isAllowedOrigin,
  sanitizeNextPath,
} from "@/lib/auth/redirects";
import { formatAuthErrorZh } from "@/lib/auth/errors";

describe("Auth callback redirect allowlist & error localization", () => {
  it("allows only safe in-app next paths and blocks open redirects", () => {
    expect(sanitizeNextPath("/")).toBe("/");
    expect(sanitizeNextPath("/admin")).toBe("/admin");
    expect(sanitizeNextPath("/auth/reset-password?verified=1")).toBe(
      "/auth/reset-password?verified=1"
    );
    expect(sanitizeNextPath("/?upgrade=set-password")).toBe("/?upgrade=set-password");

    // Open redirect & injection attempts must all fall back to "/"
    expect(sanitizeNextPath("//evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("https://evil.example/phish")).toBe("/");
    expect(sanitizeNextPath("/\\evil.example")).toBe("/");
    expect(sanitizeNextPath("javascript:alert(1)")).toBe("/");
    expect(sanitizeNextPath("/admin\r\nLocation: https://evil.example")).toBe("/");
    expect(sanitizeNextPath("/unknown-external-path")).toBe("/");
  });

  it("validates allowed callback origins strictly", () => {
    expect(isAllowedOrigin("https://atoms-demo-eta-virid.vercel.app")).toBe(true);
    expect(isAllowedOrigin("https://atoms-demo-abc123-cider5.vercel.app")).toBe(true);
    expect(isAllowedOrigin("http://localhost:3000")).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:3100")).toBe(true);

    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin("http://atoms-demo-eta-virid.vercel.app")).toBe(false);
    expect(isAllowedOrigin("javascript:alert(1)")).toBe(false);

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
    expect(formatAuthErrorZh({ code: "ACCOUNT_DISABLED" })).toContain("停用");
    expect(formatAuthErrorZh({ code: "over_email_send_rate_limit" })).toContain("频繁");
  });
});
