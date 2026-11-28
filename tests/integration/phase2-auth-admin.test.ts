import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  commitGenerationVersionRpc,
  createProjectWithInitialVersion,
  finishGenerationRunRpc,
  getProjectDetail,
  restoreProjectVersionRpc,
  startGenerationRunRpc,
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

describe("Phase 2 Supabase Auth, Hardened DB Writes, Exact Conflict & Atomic Admin Controls", () => {
  it("verifies email signup/verify, password reset + reuse error, two-user RLS isolation, exact email conflict (no LIKE wildcard), real guest binding path, disabled-account rejection on ALL 6 DB write RPCs, and atomic admin status/bootstrap RPCs", async () => {
    const admin = makeAdminClient();
    const createdUserIds: string[] = [];
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const emailA = `phase2_a_${suffix}@atomsdemo.dev`;
    const emailAWildcardLookalike = `phase2xa-${suffix}@atomsdemo.dev`;
    const emailB = `phase2-b-${suffix}@atomsdemo.dev`;
    const adminEmail = `phase2-admin-${suffix}@atomsdemo.dev`;
    const guestFreshEmail = `phase2-guest-${suffix}@atomsdemo.dev`;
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

      const { error: reuseRecErr } = await makePublicClient().auth.verifyOtp({
        token_hash: recToken,
        type: "recovery",
      });
      expect(reuseRecErr).not.toBeNull();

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

      // 4. Exact email conflict RPC (immune to SQL LIKE '_' / '%' wildcards) + Real ordinary anonymous guest binding path
      const guestClient = makePublicClient();
      const { data: anonData, error: anonErr } = await guestClient.auth.signInAnonymously();
      expect(anonErr).toBeNull();
      const guestUid = anonData.user!.id;
      createdUserIds.push(guestUid);

      // Active guest can create project normally
      const guestProj = await createProjectWithInitialVersion(
        guestClient,
        "访客真实绑定测试项目",
        INITIAL_EDITABLE_FILES
      );
      expect(guestProj.project.user_id).toBe(guestUid);

      // Exact match detects registered email case-insensitively, while '_' wildcard pattern does NOT collide
      const { data: exactMatch, error: exactErr } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: emailA.toUpperCase(), p_current_uid: guestUid }
      );
      expect(exactErr).toBeNull();
      expect(exactMatch).toBe(true);

      const { data: underscoreNonMatch, error: underscoreErr } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: emailAWildcardLookalike, p_current_uid: guestUid }
      );
      expect(underscoreErr).toBeNull();
      expect(underscoreNonMatch).toBe(false);

      const { data: percentNonMatch, error: percentErr } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: `%${suffix}@atomsdemo.dev`, p_current_uid: guestUid }
      );
      expect(percentErr).toBeNull();
      expect(percentNonMatch).toBe(false);

      // Real ordinary guest calling supabase.auth.updateUser({ email: existingEmail }) hits native Supabase conflict (email_exists)
      const { error: nativeConflictErr } = await guestClient.auth.updateUser({
        email: emailA,
      });
      expect(nativeConflictErr).not.toBeNull();
      expect(nativeConflictErr?.code).toBe("email_exists");

      // Real ordinary guest calling supabase.auth.updateUser({ email: brandNewEmail }) with manual linking enabled:
      // Must NEVER fail with manual_linking_disabled; either succeeds (pending new_email on same UID)
      // or hits Supabase built-in mailer constraints (over_email_send_rate_limit / email_address_invalid for synthetic domain)
      // when Resend Custom SMTP is not yet configured.
      const { data: realBindData, error: realBindErr } = await guestClient.auth.updateUser({
        email: guestFreshEmail,
      });
      if (realBindErr) {
        expect(["over_email_send_rate_limit", "email_address_invalid"]).toContain(
          realBindErr.code
        );
      } else {
        expect(realBindData.user?.id).toBe(guestUid);
        expect(realBindData.user?.new_email).toBe(guestFreshEmail);
      }

      // Guest project remains intact on the exact same UID
      const guestProjAfterBindAttempt = await getProjectDetail(
        guestClient,
        guestProj.project.id,
        guestUid
      );
      expect(guestProjAfterBindAttempt?.project.id).toBe(guestProj.project.id);

      // 5. Atomic admin_bootstrap_with_audit + atomic admin_set_user_status_with_audit
      const { data: adminCreated, error: adminCreateErr } =
        await admin.auth.admin.createUser({
          email: adminEmail,
          password: password1,
          email_confirm: true,
        });
      expect(adminCreateErr).toBeNull();
      const adminId = adminCreated.user!.id;
      createdUserIds.push(adminId);

      // Wildcard email must NOT match admin_bootstrap_with_audit
      const { data: wildcardBootstrap } = await admin.rpc("admin_bootstrap_with_audit", {
        p_target_email: `phase2%${suffix}@atomsdemo.dev`,
      });
      expect(wildcardBootstrap).toMatchObject({ outcome: "not_found" });

      // Exact email atomically promotes to admin + writes bootstrap_admin audit row
      const { data: bootRes, error: bootErr } = await admin.rpc(
        "admin_bootstrap_with_audit",
        { p_target_email: adminEmail.toUpperCase() }
      );
      expect(bootErr).toBeNull();
      expect(bootRes.outcome).toBe("promoted");
      expect(bootRes.user.role).toBe("admin");
      expect(bootRes.audit.action).toBe("bootstrap_admin");
      expect(bootRes.audit.target_user_id).toBe(adminId);

      // Second bootstrap call is idempotent without creating a duplicate audit row
      const { data: bootRepeat } = await admin.rpc("admin_bootstrap_with_audit", {
        p_target_email: adminEmail,
      });
      expect(bootRepeat.outcome).toBe("already_admin");
      expect(bootRepeat.audit).toBeNull();

      // Prepare an active run on projA BEFORE disabling User A so we can test commit/finish/reclaim/restore too
      const startedRunBeforeDisable = await startGenerationRunRpc(freshClientA, {
        projectId: projA.project.id,
        requestId: `req-before-disable-${suffix}`,
        baseVersionId: projA.version.id,
        userContent: "准备一个运行中的任务用于停用写入拦截测试",
      });
      expect(startedRunBeforeDisable.outcome).toBe("started");
      const activeRunId =
        startedRunBeforeDisable.outcome === "started"
          ? startedRunBeforeDisable.run.id
          : "";

      // Disable User A via atomic RPC + Auth ban
      await admin.auth.admin.updateUserById(userAId, { ban_duration: "876000h" });
      const { data: disableRpc, error: disableRpcErr } = await admin.rpc(
        "admin_set_user_status_with_audit",
        {
          p_actor_id: adminId,
          p_actor_email: adminEmail,
          p_target_user_id: userAId,
          p_action: "disable",
          p_reason: "integration hardening test",
        }
      );
      expect(disableRpcErr).toBeNull();
      expect(disableRpc.outcome).toBe("updated");
      expect(disableRpc.user.status).toBe("disabled");
      expect(disableRpc.audit.action).toBe("disable_user");

      // Idempotent duplicate disable does NOT create a second audit record
      const { data: disableRepeat } = await admin.rpc("admin_set_user_status_with_audit", {
        p_actor_id: adminId,
        p_actor_email: adminEmail,
        p_target_user_id: userAId,
        p_action: "disable",
        p_reason: "duplicate",
      });
      expect(disableRepeat.outcome).toBe("no_change");
      expect(disableRepeat.audit).toBeNull();

      // 6. DEFENSIVE DB WRITE CHECK: Existing JWT of disabled User A is rejected by RLS SELECT AND ALL 6 SECURITY DEFINER write RPCs!
      const { data: blockedProjects } = await freshClientA.from("projects").select("id");
      expect(blockedProjects).toEqual([]);

      await expect(
        createProjectWithInitialVersion(freshClientA, "停用后尝试建项目", INITIAL_EDITABLE_FILES)
      ).rejects.toThrow("ACCOUNT_DISABLED");

      const { error: reclaimErr } = await freshClientA.rpc("reclaim_stale_project_runs", {
        p_project_id: projA.project.id,
        p_stale_seconds: 135,
      });
      expect(reclaimErr?.message).toContain("ACCOUNT_DISABLED");

      await expect(
        startGenerationRunRpc(freshClientA, {
          projectId: projA.project.id,
          requestId: `req-after-disable-${suffix}`,
          baseVersionId: projA.version.id,
          userContent: "停用后尝试启动生成",
        })
      ).rejects.toThrow("ACCOUNT_DISABLED");

      await expect(
        commitGenerationVersionRpc(freshClientA, {
          projectId: projA.project.id,
          runId: activeRunId,
          files: INITIAL_EDITABLE_FILES,
          summary: "停用后尝试提交版本",
        })
      ).rejects.toThrow("ACCOUNT_DISABLED");

      await expect(
        finishGenerationRunRpc(freshClientA, {
          projectId: projA.project.id,
          runId: activeRunId,
          status: "completed",
          assistantContent: "停用后尝试结束任务",
        })
      ).rejects.toThrow("ACCOUNT_DISABLED");

      await expect(
        restoreProjectVersionRpc(freshClientA, projA.project.id, projA.version.id)
      ).rejects.toThrow("ACCOUNT_DISABLED");

      // New login while disabled fails
      const { error: bannedLoginErr } = await makePublicClient().auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(bannedLoginErr).not.toBeNull();

      // Restore User A via atomic RPC + Auth unban -> all reads & writes work again!
      await admin.auth.admin.updateUserById(userAId, { ban_duration: "none" });
      const { data: restoreRpc, error: restoreRpcErr } = await admin.rpc(
        "admin_set_user_status_with_audit",
        {
          p_actor_id: adminId,
          p_actor_email: adminEmail,
          p_target_user_id: userAId,
          p_action: "restore",
          p_reason: "restore after test",
        }
      );
      expect(restoreRpcErr).toBeNull();
      expect(restoreRpc.outcome).toBe("updated");
      expect(restoreRpc.user.status).toBe("active");
      expect(restoreRpc.audit.action).toBe("restore_user");

      const restoredClientA = makePublicClient();
      const { error: restoredLoginErr } = await restoredClientA.auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(restoredLoginErr).toBeNull();

      // Restored user can finish the prior run and restore a version cleanly
      const finishedAfterRestore = await finishGenerationRunRpc(restoredClientA, {
        projectId: projA.project.id,
        runId: activeRunId,
        status: "completed",
        assistantContent: "恢复后正常结束任务",
      });
      expect(finishedAfterRestore.outcome).toBe("finished");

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
