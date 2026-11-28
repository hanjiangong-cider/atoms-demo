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

function getAdminClient() {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY for Phase 2 E2E");
  }
  return createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

test.describe("Phase 2: Email Auth, Guest Upgrade & Admin Console", () => {
  test("verifies open-redirect defense, email verify/login/reload/logout/reset, guest in-place upgrade keeping UID & projects, existing-email conflict, normal-user isolation, and /admin RBAC + disable/restore + audit logs", async ({
    browser,
    baseURL,
  }) => {
    const admin = getAdminClient();
    const createdUserIds: string[] = [];
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const user1Email = `e2e-u1-${suffix}@example.com`;
    const user2Email = `e2e-u2-${suffix}@example.com`;
    const adminEmail = `e2e-admin-${suffix}@example.com`;
    const guestEmail = `e2e-guest-${suffix}@example.com`;
    const pass1 = "AtomsPhase2!123";
    const pass2 = "AtomsReset!456";

    try {
      // -------------------------------------------------------------
      // 1. Callback open-redirect defense (must NEVER leave app origin)
      // -------------------------------------------------------------
      const secCtx = await browser.newContext();
      const secPage = await secCtx.newPage();
      await secPage.goto(
        `${baseURL}/auth/callback?code=invalid-code&next=${encodeURIComponent("//evil.example/steal")}`
      );
      expect(secPage.url().startsWith(baseURL!)).toBe(true);
      await expect(secPage.getByTestId("verify-status-message")).toBeVisible();
      await secCtx.close();

      // -------------------------------------------------------------
      // 2. New email verification callback -> login -> refresh -> cross-browser login -> logout -> password reset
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

      // Reusing the already-consumed verification link must show Chinese error prompt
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

      // Normal user visiting /admin or /api/admin/users MUST be rejected (403)
      const normalAdminApiStatus = await page1.evaluate(async () => {
        const r = await fetch("/api/admin/users");
        return r.status;
      });
      expect(normalAdminApiStatus).toBe(403);
      await page1.goto(`${baseURL}/admin`);
      await expect(page1.getByTestId("admin-access-denied")).toBeVisible();
      await page1.goto(`${baseURL}/`);

      // Sign in as User 1 from a SECOND browser context -> recovers User 1's project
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

      // Password reset via real recovery callback link -> set new password -> login with new password
      const { data: recLink, error: recErr } = await admin.auth.admin.generateLink({
        type: "recovery",
        email: user1Email,
      });
      expect(recErr).toBeNull();

      const resetUrl = `${baseURL}/auth/callback?token_hash=${encodeURIComponent(
        recLink.properties!.hashed_token
      )}&type=recovery&next=/auth/reset-password`;
      await page1b.goto(resetUrl);
      await expect(page1b.getByTestId("reset-new-password")).toBeVisible({ timeout: 30_000 });
      await page1b.getByTestId("reset-new-password").fill(pass2);
      await page1b.getByTestId("reset-confirm-password").fill(pass2);
      await page1b.getByTestId("reset-submit-btn").click();
      await expect(page1b.getByTestId("reset-success-banner")).toBeVisible({ timeout: 30_000 });

      // Reusing recovery link shows expired/invalid Chinese error
      const reuseResetPage = await ctx1b.newPage();
      await reuseResetPage.goto(resetUrl);
      await expect(reuseResetPage.getByTestId("reset-error-banner")).toContainText("失效");
      await reuseResetPage.close();

      await ctx1b.close();

      // -------------------------------------------------------------
      // 3. Second normal user isolation (User 2 cannot read User 1's project)
      // -------------------------------------------------------------
      const { data: u2Created, error: u2Err } = await admin.auth.admin.createUser({
        email: user2Email,
        password: pass1,
        email_confirm: true,
      });
      expect(u2Err).toBeNull();
      createdUserIds.push(u2Created.user!.id);

      const ctx2 = await browser.newContext();
      const page2 = await ctx2.newPage();
      await page2.goto(`${baseURL}/?auth=login`);
      await expect(page2.getByTestId("login-email-input")).toBeVisible({ timeout: 30_000 });
      await page2.getByTestId("login-email-input").fill(user2Email);
      await page2.getByTestId("login-password-input").fill(pass1);
      await page2.getByTestId("login-submit-btn").click();
      await expect(page2.getByTestId("account-trigger-btn")).toContainText(user2Email, {
        timeout: 30_000,
      });
      const u2ReadU1Status = await page2.evaluate(async (pid) => {
        const r = await fetch(`/api/projects/${pid}`);
        return r.status;
      }, u1ProjectId);
      expect(u2ReadU1Status).toBe(404);
      await ctx2.close();

      // -------------------------------------------------------------
      // 4. Guest in-place upgrade:
      //    - Guest cannot access /admin
      //    - Trying to bind already-registered email shows conflict & preserves guest project
      //    - Upgrading to new email keeps exact same UID & projects, cross-browser login recovers them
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

      // Attempt to bind already-registered email (user1Email) -> conflict error, guest project intact
      await guestPage.getByTestId("sidebar-upgrade-btn").click();
      await guestPage.getByTestId("upgrade-email-input").fill(user1Email);
      await guestPage.getByTestId("upgrade-submit-btn").click();
      await expect(guestPage.getByTestId("auth-error-banner")).toContainText("已注册账号");
      await guestPage.getByTestId("account-dialog-close").click();
      await expect(guestPage.getByTestId(`project-item-${guestProjectId}`)).toBeVisible();

      // Complete verified in-place email upgrade on the same guest UID (without external SMTP dependency)
      const { error: verifyUpgradeErr } = await admin.auth.admin.updateUserById(guestUid, {
        email: guestEmail,
        email_confirm: true,
      });
      expect(verifyUpgradeErr).toBeNull();

      // Navigate with /?upgrade=set-password to exercise post-verification password setup UI
      await guestPage.goto(`${baseURL}/?upgrade=set-password`);
      await expect(guestPage.getByTestId("set-password-input")).toBeVisible({
        timeout: 30_000,
      });
      await guestPage.getByTestId("set-password-input").fill(pass1);
      await guestPage.getByTestId("set-password-confirm-input").fill(pass1);
      await guestPage.getByTestId("set-password-submit-btn").click();
      await expect(guestPage.getByTestId("profile-uid")).toContainText(guestUid, {
        timeout: 30_000,
      });
      await guestPage.getByTestId("account-dialog-close").click();

      // Cross-browser login with upgraded email + password recovers original guest UID & project
      const crossBrowserCtx = await browser.newContext();
      const crossPage = await crossBrowserCtx.newPage();
      await crossPage.goto(`${baseURL}/?auth=login`);
      await expect(crossPage.getByTestId("login-email-input")).toBeVisible({
        timeout: 30_000,
      });
      await crossPage.getByTestId("login-email-input").fill(guestEmail);
      await crossPage.getByTestId("login-password-input").fill(pass1);
      await crossPage.getByTestId("login-submit-btn").click();
      await expect(crossPage.getByTestId("account-trigger-btn")).toContainText(
        guestEmail,
        { timeout: 30_000 }
      );
      await expect(crossPage.getByTestId(`project-item-${guestProjectId}`)).toBeVisible({
        timeout: 30_000,
      });
      await crossBrowserCtx.close();
      await guestCtx.close();

      // -------------------------------------------------------------
      // 5. Controlled Admin Console: search, disable User 1, verify User 1 blocked, audit log, restore User 1, verify login restored
      // -------------------------------------------------------------
      const { data: adminCreated, error: adminErr } = await admin.auth.admin.createUser({
        email: adminEmail,
        password: pass1,
        email_confirm: true,
      });
      expect(adminErr).toBeNull();
      const adminId = adminCreated.user!.id;
      createdUserIds.push(adminId);

      // Promote ONLY this specific verified account to admin (controlled bootstrap equivalent)
      await admin
        .from("user_profiles")
        .update({ role: "admin" })
        .eq("id", adminId);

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

      // Disable User 1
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

      // Verify User 1's active session is IMMEDIATELY rejected (403 ACCOUNT_DISABLED)
      const disabledApiRes = await activeU1Page.evaluate(async () => {
        const r = await fetch("/api/projects");
        return { status: r.status, body: await r.json() };
      });
      expect(disabledApiRes.status).toBe(403);
      expect(disabledApiRes.body.code).toBe("ACCOUNT_DISABLED");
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
      await ctx1.close();
    } finally {
      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
    }
  });
});
