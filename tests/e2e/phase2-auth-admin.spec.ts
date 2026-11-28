import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

function loadLocalEnv(): Record<string, string> {
  const envPath = path.join(process.cwd(), ".env.local");
  const out: Record<string, string> = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    out[k] = v;
  }
  return out;
}

const localEnv = loadLocalEnv();
const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  localEnv.SUPABASE_SECRET_KEY ||
  localEnv.SUPABASE_SERVICE_ROLE_KEY;

async function resilientAdminFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      return await fetch(input, {
        ...init,
        signal: init?.signal
          ? AbortSignal.any([init.signal, controller.signal])
          : controller.signal,
      });
    } catch (err) {
      lastErr = err;
      if (attempt + 1 >= 3) throw err;
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function getAdminClient() {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY for Phase 2 E2E");
  }
  return createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: resilientAdminFetch },
  });
}

test.describe("Phase 2: Email Auth, Recovery Hardening, Switch Isolation & Admin Console", () => {
  test("verifies open-redirect defense, strict recovery verification, same-browser slow-response switch isolation, real guest upgrade conflict/submission, normal-user isolation, and atomic /admin disable/restore + audit", async ({
    browser,
    baseURL,
  }) => {
    const admin = getAdminClient();
    const createdUserIds: string[] = [];
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const user1Email = `e2e_u1_${suffix}@atomsdemo.dev`;
    const user1WildcardEmail = `e2exu1-${suffix}@atomsdemo.dev`;
    const user2Email = `e2e-u2-${suffix}@atomsdemo.dev`;
    const adminEmail = `e2e-admin-${suffix}@atomsdemo.dev`;
    const guestFreshEmail = `e2e-guest-${suffix}@atomsdemo.dev`;
    const pass1 = "AtomsPhase2!123";
    const pass2 = "AtomsReset!456";

    try {
      // -------------------------------------------------------------
      // 1. Callback open-redirect defense & unauthenticated /auth/reset-password?verified=1 spoof rejection
      // -------------------------------------------------------------
      const secCtx = await browser.newContext();
      const secPage = await secCtx.newPage();
      await secPage.goto(
        `${baseURL}/auth/callback?code=invalid-code&next=${encodeURIComponent("//evil.example/steal")}`
      );
      expect(secPage.url().startsWith(baseURL!)).toBe(true);
      await expect(secPage.getByTestId("verify-status-message")).toBeVisible();

      // Visiting /auth/reset-password?verified=1 directly WITHOUT a server-verified recovery session MUST be rejected
      await secPage.goto(`${baseURL}/auth/reset-password?verified=1`);
      await expect(secPage.getByTestId("reset-no-session-form")).toBeVisible({
        timeout: 15_000,
      });
      await expect(secPage.getByTestId("reset-new-password")).toHaveCount(0);

      // Invalid/expired recovery callback must show error banner & reject form
      await secPage.goto(
        `${baseURL}/auth/callback?token_hash=expired-invalid-token&type=recovery&next=/auth/reset-password`
      );
      await expect(secPage.getByTestId("reset-error-banner")).toBeVisible({
        timeout: 15_000,
      });
      await expect(secPage.getByTestId("reset-no-session-form")).toBeVisible();
      await expect(secPage.getByTestId("reset-new-password")).toHaveCount(0);
      await secCtx.close();

      // -------------------------------------------------------------
      // 2. Email verification -> login -> reload -> normal session rejected on /auth/reset-password -> genuine recovery -> one-time consumption & link reuse error
      // -------------------------------------------------------------
      const { data: u1Signup, error: u1Err } = await admin.auth.admin.generateLink({
        type: "signup",
        email: user1Email,
        password: pass1,
      });
      expect(u1Err).toBeNull();
      const u1Id = u1Signup.user!.id;
      const u1SignupToken = u1Signup.properties!.hashed_token;
      createdUserIds.push(u1Id);

      const ctx1 = await browser.newContext();
      const page1 = await ctx1.newPage();
      const signupCallbackUrl = `${baseURL}/auth/callback?token_hash=${encodeURIComponent(
        u1SignupToken
      )}&type=signup&next=/`;
      await page1.goto(signupCallbackUrl);

      await expect(page1.getByTestId("account-trigger-btn")).toContainText(user1Email, {
        timeout: 30_000,
      });

      // Reusing the already-consumed signup verification link must show Chinese error prompt
      const reusePage = await ctx1.newPage();
      await reusePage.goto(signupCallbackUrl);
      await expect(reusePage.getByTestId("verify-status-message")).toContainText("失效");
      await reusePage.close();

      // User 1 creates a project via UI
      await page1.getByTestId("chat-input").fill("做一个中文读书清单应用，支持添加和筛选。");
      await page1.getByTestId("chat-send-btn").click();
      await expect(page1.getByTestId("save-status-badge")).toContainText("代码已保存 · v2", {
        timeout: 45_000,
      });
      const u1ProjectId = await page1.evaluate(() =>
        window.localStorage.getItem("atoms-demo:last-project-id")
      );
      expect(u1ProjectId).toBeTruthy();

      // Refresh recovers email session & project
      await page1.reload();
      await expect(page1.getByTestId("account-trigger-btn")).toContainText(user1Email, {
        timeout: 30_000,
      });
      await expect(page1.getByTestId(`project-item-${u1ProjectId}`)).toBeVisible();

      // Normal logged-in user visiting /auth/reset-password?verified=1 MUST NOT be treated as a recovery session
      const normalResetCheckPage = await ctx1.newPage();
      await normalResetCheckPage.goto(`${baseURL}/auth/reset-password?verified=1`);
      await expect(normalResetCheckPage.getByTestId("reset-no-session-form")).toBeVisible({
        timeout: 15_000,
      });
      await expect(normalResetCheckPage.getByTestId("reset-new-password")).toHaveCount(0);
      const directCompleteRes = await normalResetCheckPage.evaluate(async () => {
        const r = await fetch("/api/auth/complete-recovery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "ShouldNotWork!123" }),
        });
        return { status: r.status, body: await r.json() };
      });
      expect(directCompleteRes.status).toBe(403);
      expect(directCompleteRes.body.code).toBe("RECOVERY_SESSION_REQUIRED");
      await normalResetCheckPage.close();

      // Normal user visiting /admin or /api/admin/users MUST be rejected (403)
      const normalAdminApiStatus = await page1.evaluate(async () => {
        const r = await fetch("/api/admin/users");
        return r.status;
      });
      expect(normalAdminApiStatus).toBe(403);
      await page1.goto(`${baseURL}/admin`);
      await expect(page1.getByTestId("admin-access-denied")).toBeVisible();
      await ctx1.close();

      // Sign in as User 1 from a SECOND browser context -> recovers User 1's project -> logout -> genuine recovery flow
      const ctx1b = await browser.newContext();
      const page1b = await ctx1b.newPage();
      await page1b.goto(`${baseURL}/?auth=login`);
      await expect(page1b.getByTestId("login-email-input")).toBeVisible({ timeout: 30_000 });
      await page1b.getByTestId("login-email-input").fill(user1Email);
      await page1b.getByTestId("login-password-input").fill(pass1);
      await page1b.getByTestId("login-submit-btn").click();
      await expect(page1b.getByTestId("account-trigger-btn")).toContainText(user1Email, {
        timeout: 30_000,
      });
      await expect(page1b.getByTestId(`project-item-${u1ProjectId}`)).toBeVisible({
        timeout: 30_000,
      });

      // Logout returns cleanly to signed-out login / guest entry
      await page1b.getByTestId("account-trigger-btn").click();
      await page1b.getByTestId("logout-btn").click();
      await expect(page1b.getByTestId("signed-out-screen")).toBeVisible();

      // Genuine password reset via real recovery callback link -> server creates opaque DB recovery session bound to (uid, session_id)
      const { data: recLink, error: recErr } = await admin.auth.admin.generateLink({
        type: "recovery",
        email: user1Email,
      });
      expect(recErr).toBeNull();

      const resetUrl = `${baseURL}/auth/callback?token_hash=${encodeURIComponent(
        recLink.properties!.hashed_token
      )}&type=recovery&next=/auth/reset-password`;
      await page1b.goto(resetUrl);
      expect(page1b.url()).not.toContain("verified=1");
      await expect(page1b.getByTestId("reset-new-password")).toBeVisible({ timeout: 30_000 });

      // Capture the raw HttpOnly opaque recovery cookie BEFORE completion to test server-side single-use replay & session binding
      const cookiesBeforeReset = await ctx1b.cookies();
      const capturedRecoveryCookie = cookiesBeforeReset.find(
        (c) => c.name === "atoms_recovery_session"
      );
      expect(capturedRecoveryCookie?.value).toBeTruthy();

      // Test cross-session binding: User 1 logged in via password in a DIFFERENT session (same UID, different session_id)
      // CANNOT reuse the captured recovery cookie!
      const otherSessionCtx = await browser.newContext();
      const otherSessionPage = await otherSessionCtx.newPage();
      await otherSessionPage.goto(`${baseURL}/?auth=login`);
      await expect(otherSessionPage.getByTestId("login-email-input")).toBeVisible({ timeout: 30_000 });
      await otherSessionPage.getByTestId("login-email-input").fill(user1Email);
      await otherSessionPage.getByTestId("login-password-input").fill(pass1);
      await otherSessionPage.getByTestId("login-submit-btn").click();
      await expect(otherSessionPage.getByTestId("account-trigger-btn")).toContainText(user1Email, {
        timeout: 30_000,
      });
      await otherSessionCtx.addCookies([
        {
          name: capturedRecoveryCookie!.name,
          value: capturedRecoveryCookie!.value,
          url: baseURL!,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const crossSessionRes = await otherSessionPage.evaluate(async () => {
        const st = await (await fetch("/api/auth/recovery-status", { cache: "no-store" })).json();
        const post = await fetch("/api/auth/complete-recovery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "CrossSessionHijack!123" }),
        });
        return { st, status: post.status, body: await post.json() };
      });
      expect(crossSessionRes.st).toMatchObject({ valid: false, reason: "session_mismatch" });
      expect(crossSessionRes.status).toBe(403);
      expect(crossSessionRes.body.code).toBe("RECOVERY_SESSION_REQUIRED");
      await otherSessionCtx.close();

      // Retry-state preservation: submitting the SAME old password returns 400 and preserves the valid recovery form for retry!
      await page1b.getByTestId("reset-new-password").fill(pass1);
      await page1b.getByTestId("reset-confirm-password").fill(pass1);
      await page1b.getByTestId("reset-submit-btn").click();
      await expect(page1b.getByTestId("reset-error-banner")).toContainText("不能与原密码相同", {
        timeout: 15_000,
      });
      await expect(page1b.getByTestId("reset-new-password")).toBeVisible();

      // Concurrent double-completion with the same recovery session: EXACTLY ONE succeeds (200), the other is rejected (409/403)!
      const concurrentResetResults = await page1b.evaluate(async (nextPass) => {
        const call = () =>
          fetch("/api/auth/complete-recovery", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: nextPass }),
          }).then(async (r) => ({ status: r.status, body: await r.json() }));
        return Promise.all([call(), call()]);
      }, pass2);
      const resetStatuses = concurrentResetResults.map((r) => r.status).sort((a, b) => a - b);
      expect(resetStatuses[0]).toBe(200);
      expect([403, 409]).toContain(resetStatuses[1]);

      // Server-side single-use replay defense: even manually re-injecting the captured raw Cookie is rejected as consumed!
      await ctx1b.addCookies([
        {
          name: capturedRecoveryCookie!.name,
          value: capturedRecoveryCookie!.value,
          url: baseURL!,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const replayRes = await page1b.evaluate(async () => {
        const st = await (await fetch("/api/auth/recovery-status", { cache: "no-store" })).json();
        const post = await fetch("/api/auth/complete-recovery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "ReplayAttempt!999" }),
        });
        return { st, status: post.status, body: await post.json() };
      });
      expect(replayRes.st).toMatchObject({ valid: false, reason: "consumed" });
      expect(replayRes.status).toBe(403);
      expect(replayRes.body.code).toBe("RECOVERY_ALREADY_USED");

      // Revisiting /auth/reset-password after completion shows no-session form!
      await page1b.goto(`${baseURL}/auth/reset-password`);
      await expect(page1b.getByTestId("reset-no-session-form")).toBeVisible({
        timeout: 15_000,
      });
      await expect(page1b.getByTestId("reset-new-password")).toHaveCount(0);

      // Reusing recovery link shows expired/invalid Chinese error
      const reuseResetPage = await ctx1b.newPage();
      await reuseResetPage.goto(resetUrl);
      await expect(reuseResetPage.getByTestId("reset-error-banner")).toContainText("失效");
      await reuseResetPage.close();

      await ctx1b.close();

      // -------------------------------------------------------------
      // 3. Same-browser account switch isolation with slow in-flight /api/projects (stale 403 & stale 200)
      // -------------------------------------------------------------
      const { data: u2Created, error: u2Err } = await admin.auth.admin.createUser({
        email: user2Email,
        password: pass1,
        email_confirm: true,
      });
      expect(u2Err).toBeNull();
      createdUserIds.push(u2Created.user!.id);

      const switchCtx = await browser.newContext();
      const switchPage = await switchCtx.newPage();
      await switchPage.goto(`${baseURL}/?auth=login`);
      await expect(switchPage.getByTestId("login-email-input")).toBeVisible({ timeout: 30_000 });
      await switchPage.getByTestId("login-email-input").fill(user1Email);
      await switchPage.getByTestId("login-password-input").fill(pass2);
      await switchPage.getByTestId("login-submit-btn").click();
      await expect(switchPage.getByTestId("account-trigger-btn")).toContainText(user1Email, {
        timeout: 30_000,
      });
      await expect(switchPage.getByTestId(`project-item-${u1ProjectId}`)).toBeVisible({
        timeout: 30_000,
      });

      // Intercept the next GET /api/projects (triggered during a project refresh/restore) and hold a stale 403 ACCOUNT_DISABLED
      // while the user immediately signs out and switches to User 2 in the SAME browser page!
      const staleListGate: { release: (() => void) | null } = { release: null };
      let interceptedStaleList = false;
      await switchPage.route("**/api/projects", async (route) => {
        if (route.request().method() === "GET" && !interceptedStaleList) {
          interceptedStaleList = true;
          await new Promise<void>((resolve) => {
            staleListGate.release = resolve;
          });
          await route
            .fulfill({
              status: 403,
              contentType: "application/json",
              body: JSON.stringify({
                code: "ACCOUNT_DISABLED",
                message: "stale disabled response from old user",
              }),
            })
            .catch(() => {
              // Expected when AbortController cancels the stale in-flight request on sign-out
            });
          return;
        }
        await route.continue();
      });

      try {
        // Trigger a project-list refresh in-page via restoring v1 on User 1, hold its GET /api/projects,
        // then sign out and log in as User 2 in the SAME browser page before releasing the stale 403!
        await switchPage.getByTestId("tab-versions").click();
        await expect(switchPage.getByTestId("restore-version-v1")).toBeVisible({ timeout: 15_000 });
        await switchPage.getByTestId("restore-version-v1").click();

        // Wait until the stale GET /api/projects is in-flight
        await expect
          .poll(() => interceptedStaleList, { timeout: 15_000 })
          .toBe(true);

        // Immediately sign out of User 1 and log in as User 2 in the SAME browser page
        await switchPage.getByTestId("account-trigger-btn").click();
        await switchPage.getByTestId("logout-btn").click();
        await expect(switchPage.getByTestId("signed-out-screen")).toBeVisible({ timeout: 15_000 });

        await switchPage.getByTestId("signed-out-login-btn").click();
        await switchPage.getByTestId("login-email-input").fill(user2Email);
        await switchPage.getByTestId("login-password-input").fill(pass1);
        await switchPage.getByTestId("login-submit-btn").click();
        await expect(switchPage.getByTestId("account-trigger-btn")).toContainText(user2Email, {
          timeout: 30_000,
        });

        // Now release User 1's held stale 403 ACCOUNT_DISABLED response — User 2 MUST remain active and isolated!
        staleListGate.release?.();
        await switchPage.waitForTimeout(800);

        await expect(switchPage.getByTestId("account-disabled-screen")).toHaveCount(0);
        await expect(switchPage.getByTestId("account-trigger-btn")).toContainText(user2Email);
        await expect(switchPage.getByTestId(`project-item-${u1ProjectId}`)).toHaveCount(0);

        // User 2 also cannot read User 1's project via API (404 via RLS)
        const u2ReadU1Status = await switchPage.evaluate(async (pid) => {
          const r = await fetch(`/api/projects/${pid}`);
          return r.status;
        }, u1ProjectId);
        expect(u2ReadU1Status).toBe(404);
      } finally {
        staleListGate.release?.();
        await switchPage.unroute("**/api/projects").catch(() => {});
        await switchCtx.close();
      }

      // -------------------------------------------------------------
      // 4. Real ordinary guest path (NO admin.updateUserById substitute!):
      //    - Guest cannot access /admin
      //    - Exact conflict check rejects user1Email (preserving guest project)
      //    - Underscore lookalike email does NOT falsely collide at /api/auth/check-upgrade-email
      //    - Real browser guest upgrade submission exercises check-upgrade-email + supabase.auth.updateUser({ email })
      // -------------------------------------------------------------
      const guestCtx = await browser.newContext();
      const guestPage = await guestCtx.newPage();
      await guestPage.goto(`${baseURL}/`);
      await expect(guestPage.getByTestId("chat-input")).toBeEnabled({ timeout: 30_000 });

      const guestAdminStatus = await guestPage.evaluate(async () => {
        const r = await fetch("/api/admin/users");
        return r.status;
      });
      expect(guestAdminStatus).toBe(403);

      const guestMeBefore = await guestPage.evaluate(async () => {
        const r = await fetch("/api/auth/me");
        return r.json();
      });
      const guestUid = guestMeBefore.account.id as string;
      expect(guestMeBefore.account.isAnonymous).toBe(true);
      createdUserIds.push(guestUid);

      // Guest creates a project
      await guestPage
        .getByTestId("chat-input")
        .fill("做一个极简计数器应用，点击按钮递增数字。");
      await guestPage.getByTestId("chat-send-btn").click();
      await expect(guestPage.getByTestId("save-status-badge")).toContainText(
        "代码已保存 · v2",
        { timeout: 45_000 }
      );
      const guestProjectId = await guestPage.evaluate(() =>
        window.localStorage.getItem("atoms-demo:last-project-id")
      );
      expect(guestProjectId).toBeTruthy();

      // Underscore wildcard lookalike MUST report available: true (no SQL ILIKE wildcard bug)
      const wildcardCheckRes = await guestPage.evaluate(async (em) => {
        const r = await fetch("/api/auth/check-upgrade-email", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: em }),
        });
        return { status: r.status, body: await r.json() };
      }, user1WildcardEmail);
      expect(wildcardCheckRes.status).toBe(200);
      expect(wildcardCheckRes.body.available).toBe(true);

      // Attempt to bind already-registered email (user1Email) -> conflict error, guest project intact
      await guestPage.getByTestId("sidebar-upgrade-btn").click();
      await guestPage.getByTestId("upgrade-email-input").fill(user1Email);
      await guestPage.getByTestId("upgrade-submit-btn").click();
      await expect(guestPage.getByTestId("auth-error-banner")).toContainText("已注册账号");

      // Submit real brand-new email via guest upgrade form -> exercises real supabase.auth.updateUser({ email })
      // Either shows verification-sent notice or localized default-mailer notice (rate limit / synthetic test domain without Custom SMTP).
      await guestPage.getByTestId("upgrade-email-input").fill(guestFreshEmail);
      await guestPage.getByTestId("upgrade-submit-btn").click();
      await expect(
        guestPage.locator('[data-testid="auth-notice-banner"], [data-testid="auth-error-banner"]')
      ).toBeVisible({ timeout: 15_000 });
      const bannerText = await guestPage
        .locator('[data-testid="auth-notice-banner"], [data-testid="auth-error-banner"]')
        .innerText();
      expect(
        bannerText.includes("验证邮件已发送") ||
          bannerText.includes("邮件发送过于频繁") ||
          bannerText.includes("暂不支持发信") ||
          bannerText.includes("认证邮件发送失败")
      ).toBe(true);

      await guestPage.getByTestId("account-dialog-close").click();
      await expect(guestPage.getByTestId(`project-item-${guestProjectId}`)).toBeVisible();
      await guestCtx.close();

      // -------------------------------------------------------------
      // 5. Controlled Admin Console (via atomic admin_bootstrap_with_audit):
      //    search, disable User 1, verify User 1 blocked on read & write, audit log, restore User 1, verify login restored
      // -------------------------------------------------------------
      const { data: adminCreated, error: adminErr } = await admin.auth.admin.createUser({
        email: adminEmail,
        password: pass1,
        email_confirm: true,
      });
      expect(adminErr).toBeNull();
      const adminId = adminCreated.user!.id;
      createdUserIds.push(adminId);

      // Promote ONLY this specific verified account using the atomic bootstrap RPC
      const { data: bootData, error: bootErr } = await admin.rpc(
        "admin_bootstrap_with_audit",
        { p_target_email: adminEmail }
      );
      expect(bootErr).toBeNull();
      expect(bootData.outcome).toBe("promoted");

      const adminCtx = await browser.newContext();
      const adminPage = await adminCtx.newPage();
      await adminPage.goto(`${baseURL}/?auth=login`);
      await expect(adminPage.getByTestId("login-email-input")).toBeVisible({
        timeout: 30_000,
      });
      await adminPage.getByTestId("login-email-input").fill(adminEmail);
      await adminPage.getByTestId("login-password-input").fill(pass1);
      await adminPage.getByTestId("login-submit-btn").click();
      await expect(adminPage.getByTestId("header-admin-link")).toBeVisible({
        timeout: 30_000,
      });

      await adminPage.getByTestId("header-admin-link").click();
      await expect(adminPage.getByTestId("admin-console")).toBeVisible({
        timeout: 30_000,
      });

      // Search for User 1
      await adminPage.getByTestId("admin-search-input").fill(user1Email);
      await adminPage.getByTestId("admin-search-btn").click();
      await expect(adminPage.getByTestId(`admin-user-row-${u1Id}`)).toBeVisible({
        timeout: 15_000,
      });

      // Establish a fresh active session for User 1 using the new reset password (pass2)
      const activeU1Ctx = await browser.newContext();
      const activeU1Page = await activeU1Ctx.newPage();
      await activeU1Page.goto(`${baseURL}/?auth=login`);
      await expect(activeU1Page.getByTestId("login-email-input")).toBeVisible({
        timeout: 30_000,
      });
      await activeU1Page.getByTestId("login-email-input").fill(user1Email);
      await activeU1Page.getByTestId("login-password-input").fill(pass2);
      await activeU1Page.getByTestId("login-submit-btn").click();
      await expect(activeU1Page.getByTestId("account-trigger-btn")).toContainText(
        user1Email,
        { timeout: 30_000 }
      );
      const beforeDisableStatus = await activeU1Page.evaluate(async () => {
        const r = await fetch("/api/projects");
        return r.status;
      });
      expect(beforeDisableStatus).toBe(200);

      // Verify concurrent cross-action API requests (disable + restore in parallel) stay consistent via Postgres lease
      const concurrentAdminRes = await adminPage.evaluate(async (targetId) => {
        const call = (action: "disable" | "restore") =>
          fetch(`/api/admin/users/${targetId}/status`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, reason: `concurrent-${action}` }),
          }).then(async (r) => ({ action, status: r.status, body: await r.json() }));
        return Promise.all([call("disable"), call("restore")]);
      }, u1Id);
      const adminStatuses = concurrentAdminRes.map((r) => r.status).sort((a, b) => a - b);
      // Either one succeeds and the overlapping one gets 409 OPERATION_IN_PROGRESS, or they serialize cleanly as 200+200
      expect(adminStatuses[0]).toBe(200);
      expect([200, 409]).toContain(adminStatuses[1]);

      // Ensure User 1 is back to active before running deterministic UI disable -> verify blocked -> restore flow
      await adminPage.evaluate(async (targetId) => {
        await fetch(`/api/admin/users/${targetId}/status`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "restore", reason: "normalize-active" }),
        });
      }, u1Id);
      await adminPage.getByTestId("admin-search-btn").click();
      await expect(adminPage.getByTestId(`user-status-${u1Id}`)).toContainText("启用中", {
        timeout: 15_000,
      });

      // Disable User 1 via Admin UI
      await adminPage.getByTestId(`disable-user-${u1Id}`).click();
      await expect(adminPage.getByTestId(`user-status-${u1Id}`)).toContainText("已停用", {
        timeout: 15_000,
      });
      await expect(
        adminPage.getByTestId("admin-audit-table").getByText(user1Email).first()
      ).toBeVisible();
      await expect(
        adminPage.getByTestId("audit-row-disable_user").first()
      ).toBeVisible();

      // Verify User 1's active session is IMMEDIATELY rejected on BOTH reads and writes (403 ACCOUNT_DISABLED)
      const disabledReadRes = await activeU1Page.evaluate(async () => {
        const r = await fetch("/api/projects");
        return { status: r.status, body: await r.json() };
      });
      expect(disabledReadRes.status).toBe(403);
      expect(disabledReadRes.body.code).toBe("ACCOUNT_DISABLED");

      const disabledWriteRes = await activeU1Page.evaluate(async () => {
        const r = await fetch("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: "停用后尝试新建项目" }),
        });
        return { status: r.status, body: await r.json() };
      });
      expect(disabledWriteRes.status).toBe(403);
      expect(disabledWriteRes.body.code).toBe("ACCOUNT_DISABLED");
      await activeU1Ctx.close();

      // Restore User 1
      await adminPage.getByTestId(`restore-user-${u1Id}`).click();
      await expect(adminPage.getByTestId(`user-status-${u1Id}`)).toContainText("启用中", {
        timeout: 15_000,
      });
      await expect(
        adminPage.getByTestId("audit-row-restore_user").first()
      ).toBeVisible();

      // User 1 can now log back in with the reset password (pass2) and see original project!
      const restoredCtx = await browser.newContext();
      const restoredPage = await restoredCtx.newPage();
      await restoredPage.goto(`${baseURL}/?auth=login`);
      await expect(restoredPage.getByTestId("login-email-input")).toBeVisible({
        timeout: 30_000,
      });
      await restoredPage.getByTestId("login-email-input").fill(user1Email);
      await restoredPage.getByTestId("login-password-input").fill(pass2);
      await restoredPage.getByTestId("login-submit-btn").click();
      await expect(restoredPage.getByTestId("account-trigger-btn")).toContainText(
        user1Email,
        { timeout: 30_000 }
      );
      await expect(restoredPage.getByTestId(`project-item-${u1ProjectId}`)).toBeVisible({
        timeout: 30_000,
      });

      await restoredCtx.close();
      await adminCtx.close();
    } finally {
      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
    }
  });
});
