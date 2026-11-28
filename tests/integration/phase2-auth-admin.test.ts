import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createProjectWithInitialVersion,
  getProjectDetail,
} from "@/lib/db/projects";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";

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

async function resilientFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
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
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastErr;
}

const localEnv = loadLocalEnv();
const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_PUB_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  localEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SUPABASE_SECRET_KEY =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  localEnv.SUPABASE_SECRET_KEY ||
  localEnv.SUPABASE_SERVICE_ROLE_KEY;

function makePublicClient(): SupabaseClient {
  if (!SUPABASE_URL || !SUPABASE_PUB_KEY) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  }
  return createClient(SUPABASE_URL, SUPABASE_PUB_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: resilientFetch },
  });
}

function makeAdminClient(): SupabaseClient {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    throw new Error("Missing SUPABASE_SECRET_KEY");
  }
  return createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: resilientFetch },
  });
}

describe("Phase 2 Supabase Auth, Guest Upgrade, Isolation & Admin Controls", () => {
  it("verifies email signup/verify, password reset + link reuse error, in-place guest upgrade keeping UID/projects, two-user RLS isolation, and admin disable/restore enforcement", async () => {
    const admin = makeAdminClient();
    const createdUserIds: string[] = [];
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const emailA = `phase2-a-${suffix}@example.com`;
    const emailB = `phase2-b-${suffix}@example.com`;
    const guestUpgradeEmail = `phase2-guest-${suffix}@example.com`;
    const password1 = "Phase2Pass!2026";
    const password2 = "Phase2Reset!2026";

    try {
      // 1. Signup + verify User A via real Supabase signup token_hash
      const { data: linkA, error: linkAErr } = await admin.auth.admin.generateLink({
        type: "signup",
        email: emailA,
        password: password1,
      });
      expect(linkAErr).toBeNull();
      const userAId = linkA.user!.id;
      const signupTokenA = linkA.properties!.hashed_token;
      createdUserIds.push(userAId);

      const clientA = makePublicClient();
      const { error: verifyAErr } = await clientA.auth.verifyOtp({
        token_hash: signupTokenA,
        type: "signup",
      });
      expect(verifyAErr).toBeNull();

      // Reusing the same signup token_hash must fail
      const { error: reuseSignupErr } = await makePublicClient().auth.verifyOtp({
        token_hash: signupTokenA,
        type: "signup",
      });
      expect(reuseSignupErr).not.toBeNull();

      // Default role must be 'user' and active; user cannot read admin_audit_logs or promote self
      const { data: profileA } = await clientA
        .from("user_profiles")
        .select("*")
        .eq("id", userAId)
        .single();
      expect(profileA?.role).toBe("user");
      expect(profileA?.status).toBe("active");
      expect(profileA?.is_anonymous).toBe(false);
      expect(profileA?.email_confirmed_at).toBeTruthy();

      const { error: selfPromoteErr } = await clientA
        .from("user_profiles")
        .update({ role: "admin" })
        .eq("id", userAId);
      expect(selfPromoteErr).not.toBeNull();

      const { error: auditReadErr } = await clientA
        .from("admin_audit_logs")
        .select("*");
      expect(auditReadErr).not.toBeNull();

      // 2. Create User B and verify two normal accounts are strictly isolated
      const { data: createdB, error: createBErr } = await admin.auth.admin.createUser({
        email: emailB,
        password: password1,
        email_confirm: true,
      });
      expect(createBErr).toBeNull();
      const userBId = createdB.user!.id;
      createdUserIds.push(userBId);

      const clientB = makePublicClient();
      const { error: loginBErr } = await clientB.auth.signInWithPassword({
        email: emailB,
        password: password1,
      });
      expect(loginBErr).toBeNull();

      const projA = await createProjectWithInitialVersion(
        clientA,
        "普通账号A专属项目",
        INITIAL_EDITABLE_FILES
      );
      const bCannotSeeA = await getProjectDetail(clientB, projA.project.id, userBId);
      expect(bCannotSeeA).toBeNull();

      // User B cannot see User A's profile via RLS
      const { data: bSeesProfiles } = await clientB.from("user_profiles").select("id");
      expect((bSeesProfiles ?? []).map((r) => r.id)).toEqual([userBId]);

      // 3. Password reset via real recovery token_hash + link reuse error
      const { data: recLink, error: recErr } = await admin.auth.admin.generateLink({
        type: "recovery",
        email: emailA,
      });
      expect(recErr).toBeNull();
      const recToken = recLink.properties!.hashed_token;

      const recoveryClient = makePublicClient();
      const { error: verifyRecErr } = await recoveryClient.auth.verifyOtp({
        token_hash: recToken,
        type: "recovery",
      });
      expect(verifyRecErr).toBeNull();

      const { error: pwdUpdateErr } = await recoveryClient.auth.updateUser({
        password: password2,
      });
      expect(pwdUpdateErr).toBeNull();

      // Reusing recovery token_hash must fail
      const { error: reuseRecErr } = await makePublicClient().auth.verifyOtp({
        token_hash: recToken,
        type: "recovery",
      });
      expect(reuseRecErr).not.toBeNull();

      // Old password fails, new password succeeds in a fresh client
      const { error: oldPwdErr } = await makePublicClient().auth.signInWithPassword({
        email: emailA,
        password: password1,
      });
      expect(oldPwdErr).not.toBeNull();

      const freshClientA = makePublicClient();
      const { error: newPwdErr } = await freshClientA.auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(newPwdErr).toBeNull();
      const aDetailAfterRelogin = await getProjectDetail(
        freshClientA,
        projA.project.id,
        userAId
      );
      expect(aDetailAfterRelogin?.project.name).toBe("普通账号A专属项目");

      // 4. In-place anonymous guest upgrade preserving UID & projects
      const guestClient = makePublicClient();
      const { data: anonData, error: anonErr } = await guestClient.auth.signInAnonymously();
      expect(anonErr).toBeNull();
      const guestUid = anonData.user!.id;
      createdUserIds.push(guestUid);

      const guestProj = await createProjectWithInitialVersion(
        guestClient,
        "访客升级保留项目",
        INITIAL_EDITABLE_FILES
      );

      // Upgrade in-place on exact same UID (simulating verified email + password setup)
      const { data: upgradedAuth, error: upgradeErr } =
        await admin.auth.admin.updateUserById(guestUid, {
          email: guestUpgradeEmail,
          password: password1,
          email_confirm: true,
        });
      expect(upgradeErr).toBeNull();
      expect(upgradedAuth.user!.id).toBe(guestUid);

      // Another browser/client signing in with upgraded email + password gets exact same UID & original project!
      const secondBrowserClient = makePublicClient();
      const { data: upgradedLogin, error: upgradedLoginErr } =
        await secondBrowserClient.auth.signInWithPassword({
          email: guestUpgradeEmail,
          password: password1,
        });
      expect(upgradedLoginErr).toBeNull();
      expect(upgradedLogin.user!.id).toBe(guestUid);

      const recoveredGuestProj = await getProjectDetail(
        secondBrowserClient,
        guestProj.project.id,
        guestUid
      );
      expect(recoveredGuestProj?.project.id).toBe(guestProj.project.id);
      expect(recoveredGuestProj?.project.name).toBe("访客升级保留项目");

      // 5. Disabling User A blocks both DB RLS reads AND new logins; restoring recovers access
      await admin.auth.admin.updateUserById(userAId, { ban_duration: "876000h" });
      await admin
        .from("user_profiles")
        .update({ status: "disabled", disabled_reason: "integration test" })
        .eq("id", userAId);

      // Existing JWT of User A can no longer read projects via RLS (is_active_account = false)
      const { data: blockedProjects } = await freshClientA.from("projects").select("id");
      expect(blockedProjects).toEqual([]);

      // New login while disabled fails
      const { error: bannedLoginErr } = await makePublicClient().auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(bannedLoginErr).not.toBeNull();

      // Restore User A -> can log in again and see original project
      await admin.auth.admin.updateUserById(userAId, { ban_duration: "none" });
      await admin
        .from("user_profiles")
        .update({ status: "active", disabled_reason: null })
        .eq("id", userAId);

      const restoredClientA = makePublicClient();
      const { error: restoredLoginErr } = await restoredClientA.auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(restoredLoginErr).toBeNull();
      const restoredDetail = await getProjectDetail(
        restoredClientA,
        projA.project.id,
        userAId
      );
      expect(restoredDetail?.project.name).toBe("普通账号A专属项目");
    } finally {
      for (const uid of createdUserIds) {
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
    }
  });
});
