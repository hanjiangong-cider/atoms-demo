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
import {
  generateOpaqueRecoveryToken,
  hashRecoveryToken,
} from "@/lib/auth/recovery-cookie";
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

describe("Phase 2 Supabase Auth, Cross-Instance Admin Lease, Session-Bound Recovery & Hardened DB Writes", () => {
  it("verifies signup/verify, session-bound atomic single-use recovery (positive/retry/concurrent/replay/expired), cross-instance admin lease concurrency/idempotency/fencing, exact conflict, real guest binding path, and disabled-account rejection on ALL 6 DB write RPCs", async () => {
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

      // Default role must be 'user' and active; user cannot read admin_audit_logs, password_recovery_sessions, or promote self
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

      const { error: recoveryTableReadErr } = await clientA
        .from("password_recovery_sessions")
        .select("*");
      expect(recoveryTableReadErr).not.toBeNull();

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

      const { data: bSeesProfiles } = await clientB.from("user_profiles").select("id");
      expect((bSeesProfiles ?? []).map((r) => r.id)).toEqual([userBId]);

      // 3. Server-side atomic single-use recovery session RPCs in Postgres (session-binding, retry, concurrent double-claim, replay, expired)
      const tokenHash1 = hashRecoveryToken(generateOpaqueRecoveryToken());
      const sessionA1 = `sess-rec-${suffix}-1`;
      const sessionA2 = `sess-rec-${suffix}-2`;

      const { data: createdRec, error: createdRecErr } = await admin.rpc(
        "create_password_recovery_session",
        {
          p_token_hash: tokenHash1,
          p_user_id: userAId,
          p_session_id: sessionA1,
          p_ttl_seconds: 600,
        }
      );
      expect(createdRecErr).toBeNull();
      expect(createdRec?.id).toBeTruthy();

      // Bound strictly to (userAId, sessionA1): same user with different session_id is rejected
      const { data: checkGood } = await admin.rpc("check_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(checkGood?.valid).toBe(true);

      const { data: checkWrongSession } = await admin.rpc("check_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA2,
      });
      expect(checkWrongSession).toMatchObject({ valid: false, reason: "session_mismatch" });

      // Claim -> Release preserves active retry state
      const { data: firstClaim } = await admin.rpc("claim_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(firstClaim?.outcome).toBe("claimed");

      const { data: released } = await admin.rpc("release_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(released?.released).toBe(true);

      // Concurrent double-claim against Postgres: EXACTLY ONE claims, the other gets in_progress!
      const [concClaim1, concClaim2] = await Promise.all([
        admin.rpc("claim_password_recovery_session", {
          p_token_hash: tokenHash1,
          p_user_id: userAId,
          p_session_id: sessionA1,
        }),
        admin.rpc("claim_password_recovery_session", {
          p_token_hash: tokenHash1,
          p_user_id: userAId,
          p_session_id: sessionA1,
        }),
      ]);
      const outcomes = [concClaim1.data?.outcome, concClaim2.data?.outcome].sort();
      expect(outcomes).toEqual(["claimed", "in_progress"]);

      // Consume permanently -> subsequent check & claim return consumed (cross-instance replay blocked!)
      const { data: consumed } = await admin.rpc("consume_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(consumed?.consumed).toBe(true);

      const { data: checkConsumed } = await admin.rpc("check_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(checkConsumed).toMatchObject({ valid: false, reason: "consumed" });

      const { data: claimConsumed } = await admin.rpc("claim_password_recovery_session", {
        p_token_hash: tokenHash1,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(claimConsumed).toMatchObject({ outcome: "consumed" });

      // Expired recovery token check & claim
      const expiredTokenHash = hashRecoveryToken(generateOpaqueRecoveryToken());
      await admin.rpc("create_password_recovery_session", {
        p_token_hash: expiredTokenHash,
        p_user_id: userAId,
        p_session_id: sessionA1,
        p_ttl_seconds: 60,
      });
      await admin
        .from("password_recovery_sessions")
        .update({ expires_at: new Date(Date.now() - 5_000).toISOString() })
        .eq("token_hash", expiredTokenHash);

      const { data: checkExpired } = await admin.rpc("check_password_recovery_session", {
        p_token_hash: expiredTokenHash,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(checkExpired).toMatchObject({ valid: false, reason: "expired" });

      const { data: claimExpired } = await admin.rpc("claim_password_recovery_session", {
        p_token_hash: expiredTokenHash,
        p_user_id: userAId,
        p_session_id: sessionA1,
      });
      expect(claimExpired).toMatchObject({ outcome: "expired" });

      // Real Supabase Auth password reset via recovery token_hash + link reuse error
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

      // 4. Exact email conflict RPC (no LIKE wildcards) + Real ordinary anonymous guest binding path
      const guestClient = makePublicClient();
      const { data: anonData, error: anonErr } = await guestClient.auth.signInAnonymously();
      expect(anonErr).toBeNull();
      const guestUid = anonData.user!.id;
      createdUserIds.push(guestUid);

      const guestProj = await createProjectWithInitialVersion(
        guestClient,
        "访客真实绑定测试项目",
        INITIAL_EDITABLE_FILES
      );
      expect(guestProj.project.user_id).toBe(guestUid);

      const { data: exactMatch, error: exactErr } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: emailA.toUpperCase(), p_current_uid: guestUid }
      );
      expect(exactErr).toBeNull();
      expect(exactMatch).toBe(true);

      const { data: underscoreNonMatch } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: emailAWildcardLookalike, p_current_uid: guestUid }
      );
      expect(underscoreNonMatch).toBe(false);

      const { data: percentNonMatch } = await admin.rpc(
        "is_email_registered_by_other",
        { p_email: `%${suffix}@atomsdemo.dev`, p_current_uid: guestUid }
      );
      expect(percentNonMatch).toBe(false);

      const { error: nativeConflictErr } = await guestClient.auth.updateUser({
        email: emailA,
      });
      expect(nativeConflictErr).not.toBeNull();
      expect(nativeConflictErr?.code).toBe("email_exists");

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

      const guestProjAfterBindAttempt = await getProjectDetail(
        guestClient,
        guestProj.project.id,
        guestUid
      );
      expect(guestProjAfterBindAttempt?.project.id).toBe(guestProj.project.id);

      // 5. Atomic admin_bootstrap_with_audit + Cross-instance leased admin status RPCs (concurrency, fencing, idempotency)
      const { data: adminCreated, error: adminCreateErr } =
        await admin.auth.admin.createUser({
          email: adminEmail,
          password: password1,
          email_confirm: true,
        });
      expect(adminCreateErr).toBeNull();
      const adminId = adminCreated.user!.id;
      createdUserIds.push(adminId);

      const { data: wildcardBootstrap } = await admin.rpc("admin_bootstrap_with_audit", {
        p_target_email: `phase2%${suffix}@atomsdemo.dev`,
      });
      expect(wildcardBootstrap).toMatchObject({ outcome: "not_found" });

      const { data: bootRes, error: bootErr } = await admin.rpc(
        "admin_bootstrap_with_audit",
        { p_target_email: adminEmail.toUpperCase() }
      );
      expect(bootErr).toBeNull();
      expect(bootRes.outcome).toBe("promoted");
      expect(bootRes.user.role).toBe("admin");
      expect(bootRes.audit.action).toBe("bootstrap_admin");

      const { data: bootRepeat } = await admin.rpc("admin_bootstrap_with_audit", {
        p_target_email: adminEmail,
      });
      expect(bootRepeat.outcome).toBe("already_admin");
      expect(bootRepeat.audit).toBeNull();

      // Prepare an active run on projA BEFORE disabling User A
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

      // Cross-instance concurrency: two overlapping admin_begin_user_status_op calls -> ONLY ONE acquires lease!
      const [beginDisable, beginCompetingRestore] = await Promise.all([
        admin.rpc("admin_begin_user_status_op", {
          p_actor_id: adminId,
          p_target_user_id: userAId,
          p_action: "disable",
          p_lease_seconds: 15,
        }),
        admin.rpc("admin_begin_user_status_op", {
          p_actor_id: adminId,
          p_target_user_id: userAId,
          p_action: "restore",
          p_lease_seconds: 15,
        }),
      ]);
      const beginOutcomes = [beginDisable.data?.outcome, beginCompetingRestore.data?.outcome].sort();
      expect(beginOutcomes).toEqual(["acquired", "in_progress"]);
      const acquiredToken =
        beginDisable.data?.outcome === "acquired"
          ? beginDisable.data.op_token
          : beginCompetingRestore.data.op_token;

      // Inspect lease confirms ownership; release cleanly for deterministic disable test below
      const { data: inspected } = await admin.rpc("admin_inspect_user_status_lease", {
        p_target_user_id: userAId,
        p_op_token: acquiredToken,
      });
      expect(inspected).toMatchObject({ owns_lease: true, current_status: "active" });
      await admin.rpc("admin_release_user_status_lease", {
        p_target_user_id: userAId,
        p_op_token: acquiredToken,
        p_auth_synced: true,
      });

      // Normal leased disable: begin -> Auth ban -> fenced commit
      const { data: disableLease } = await admin.rpc("admin_begin_user_status_op", {
        p_actor_id: adminId,
        p_target_user_id: userAId,
        p_action: "disable",
        p_lease_seconds: 15,
      });
      expect(disableLease?.outcome).toBe("acquired");

      await admin.auth.admin.updateUserById(userAId, { ban_duration: "876000h" });
      const { data: disableCommit, error: disableCommitErr } = await admin.rpc(
        "admin_commit_user_status_with_audit",
        {
          p_actor_id: adminId,
          p_actor_email: adminEmail,
          p_target_user_id: userAId,
          p_op_token: disableLease.op_token,
          p_action: "disable",
          p_reason: "round2 cross-instance lease test",
        }
      );
      expect(disableCommitErr).toBeNull();
      expect(disableCommit.outcome).toBe("updated");
      expect(disableCommit.user.status).toBe("disabled");
      expect(disableCommit.user.auth_sync_status).toBe("synced");
      expect(disableCommit.audit.action).toBe("disable_user");

      // Reusing stale op_token is fenced out with lease_lost!
      const { data: staleCommit } = await admin.rpc("admin_commit_user_status_with_audit", {
        p_actor_id: adminId,
        p_actor_email: adminEmail,
        p_target_user_id: userAId,
        p_op_token: disableLease.op_token,
        p_action: "restore",
        p_reason: "stale fencing token",
      });
      expect(staleCommit?.outcome).toBe("lease_lost");

      // Idempotent duplicate disable produces no_change and NO second audit row
      const { data: dupLease } = await admin.rpc("admin_begin_user_status_op", {
        p_actor_id: adminId,
        p_target_user_id: userAId,
        p_action: "disable",
        p_lease_seconds: 15,
      });
      const { data: dupCommit } = await admin.rpc("admin_commit_user_status_with_audit", {
        p_actor_id: adminId,
        p_actor_email: adminEmail,
        p_target_user_id: userAId,
        p_op_token: dupLease.op_token,
        p_action: "disable",
        p_reason: "duplicate",
      });
      expect(dupCommit.outcome).toBe("no_change");
      expect(dupCommit.audit).toBeNull();

      // 6. DEFENSIVE DB WRITE CHECK: Existing JWT of disabled User A is rejected by RLS SELECT AND ALL 6 write RPCs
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

      const { error: bannedLoginErr } = await makePublicClient().auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(bannedLoginErr).not.toBeNull();

      // Restore User A via leased RPC + Auth unban -> all reads & writes work again
      const { data: restoreLease } = await admin.rpc("admin_begin_user_status_op", {
        p_actor_id: adminId,
        p_target_user_id: userAId,
        p_action: "restore",
        p_lease_seconds: 15,
      });
      await admin.auth.admin.updateUserById(userAId, { ban_duration: "none" });
      const { data: restoreCommit, error: restoreCommitErr } = await admin.rpc(
        "admin_commit_user_status_with_audit",
        {
          p_actor_id: adminId,
          p_actor_email: adminEmail,
          p_target_user_id: userAId,
          p_op_token: restoreLease.op_token,
          p_action: "restore",
          p_reason: "restore after test",
        }
      );
      expect(restoreCommitErr).toBeNull();
      expect(restoreCommit.outcome).toBe("updated");
      expect(restoreCommit.user.status).toBe("active");
      expect(restoreCommit.audit.action).toBe("restore_user");

      const restoredClientA = makePublicClient();
      const { error: restoredLoginErr } = await restoredClientA.auth.signInWithPassword({
        email: emailA,
        password: password2,
      });
      expect(restoredLoginErr).toBeNull();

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
