import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { resolveActiveAuthenticatedContext } from "@/lib/auth/server-auth";
import { executeAdminUserStatusChange } from "@/lib/admin/user-status-service";
import {
  executeCompleteRecovery,
  extractSessionIdFromAccessToken,
  generateOpaqueRecoveryToken,
  hashRecoveryToken,
  hasRecoveryAmrClaim,
} from "@/lib/auth/recovery-cookie";
import type { AdminAuditLogRecord, UserProfileRecord } from "@/lib/types";

const MOCK_SUPABASE = {} as SupabaseClient;

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    app_metadata: {},
    user_metadata: {},
    aud: "authenticated",
    created_at: "2026-01-01T00:00:00.000Z",
    email: "user@atomsdemo.dev",
    email_confirmed_at: "2026-01-01T00:00:00.000Z",
    is_anonymous: false,
    ...overrides,
  } as User;
}

function makeProfile(overrides: Partial<UserProfileRecord> = {}): UserProfileRecord {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    email: "target@atomsdemo.dev",
    is_anonymous: false,
    email_confirmed_at: "2026-01-01T00:00:00.000Z",
    role: "user",
    status: "active",
    disabled_at: null,
    disabled_by: null,
    disabled_reason: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Fail-closed server auth resolution", () => {
  it("fails closed with 503 when profile lookup returns a query error or throws", async () => {
    const user = makeUser();
    const resErr = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user, sessionId: "sess-1" }),
      lookupProfile: async () => ({ ok: false, reason: "query_error" }),
    });
    expect(resErr).toMatchObject({
      ok: false,
      status: 503,
      code: "ACCOUNT_STATUS_UNAVAILABLE",
    });

    const resThrow = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user, sessionId: "sess-1" }),
      lookupProfile: async () => {
        throw new Error("db timeout");
      },
    });
    expect(resThrow).toMatchObject({
      ok: false,
      status: 503,
      code: "ACCOUNT_STATUS_UNAVAILABLE",
    });
  });

  it("fails closed with 503 when user_profiles row is missing (never synthesizes active)", async () => {
    const user = makeUser();
    const res = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user, sessionId: "sess-1" }),
      lookupProfile: async () => ({ ok: false, reason: "missing_profile" }),
    });
    expect(res).toMatchObject({
      ok: false,
      status: 503,
      code: "ACCOUNT_STATUS_UNAVAILABLE",
    });
  });

  it("rejects disabled or banned accounts with 403 and accepts confirmed active accounts", async () => {
    const user = makeUser();
    const disabled = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user, sessionId: "sess-1" }),
      lookupProfile: async () => ({
        ok: true,
        profile: makeProfile({ id: user.id, status: "disabled" }),
      }),
    });
    expect(disabled).toMatchObject({
      ok: false,
      status: 403,
      code: "ACCOUNT_DISABLED",
    });

    const banned = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user: null, sessionId: null, banned: true }),
      lookupProfile: async () => ({ ok: true, profile: makeProfile() }),
    });
    expect(banned).toMatchObject({
      ok: false,
      status: 403,
      code: "ACCOUNT_DISABLED",
    });

    const active = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user, sessionId: "sess-1" }),
      lookupProfile: async () => ({
        ok: true,
        profile: makeProfile({ id: user.id, status: "active" }),
      }),
    });
    expect(active.ok).toBe(true);
    if (active.ok) {
      expect(active.sessionId).toBe("sess-1");
    }
  });
});

describe("Cross-instance leased admin user status + audit consistency (fault injection)", () => {
  const actorId = "11111111-1111-4111-8111-111111111111";
  const targetId = "22222222-2222-4222-8222-222222222222";
  const opToken = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  it("rejects overlapping cross-instance operations with 409 BEFORE touching Supabase Auth", async () => {
    const updateAuthBan = vi.fn();
    const commitStatusWithAudit = vi.fn();
    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: { outcome: "in_progress", current_status: "active", status_version: 2 },
          error: null,
        }),
        updateAuthBan,
        commitStatusWithAudit,
        inspectStatusLease: vi.fn(),
        releaseStatusLease: vi.fn(),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "restore" }
    );

    expect(updateAuthBan).not.toHaveBeenCalled();
    expect(commitStatusWithAudit).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      code: "OPERATION_IN_PROGRESS",
    });
  });

  it("reconciles Auth to authoritative DB status under lease when Auth ban call fails", async () => {
    const authCalls: Array<[string, string]> = [];
    const releaseCalls: Array<{ authSynced: boolean }> = [];
    const commitStatusWithAudit = vi.fn();

    let call = 0;
    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId, status: "active" }),
          },
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          call += 1;
          authCalls.push([uid, duration]);
          return call === 1 ? { error: { message: "upstream 502" } } : { error: null };
        },
        commitStatusWithAudit,
        inspectStatusLease: async () => ({
          data: {
            outcome: "ok",
            owns_lease: true,
            current_status: "active",
            status_version: 1,
            auth_sync_status: "pending",
          },
          error: null,
        }),
        releaseStatusLease: async ({ authSynced }) => {
          releaseCalls.push({ authSynced });
          return { data: { released: true }, error: null };
        },
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(commitStatusWithAudit).not.toHaveBeenCalled();
    expect(authCalls).toEqual([
      [targetId, "876000h"],
      [targetId, "none"], // Authoritative DB status is 'active' -> reconciled to 'none'
    ]);
    expect(releaseCalls).toEqual([{ authSynced: true }]);
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "AUTH_UPDATE_FAILED",
      compensated: true,
    });
  });

  it("reconciles Auth to authoritative DB status and returns 500 when atomic DB+audit commit fails while still owning lease", async () => {
    const authCalls: Array<[string, string]> = [];
    const releaseCalls: Array<{ authSynced: boolean }> = [];

    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId, status: "active" }),
          },
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          authCalls.push([uid, duration]);
          return { error: null };
        },
        commitStatusWithAudit: async () => ({
          data: null,
          error: { message: "simulated audit constraint failure" },
        }),
        inspectStatusLease: async () => ({
          data: {
            outcome: "ok",
            owns_lease: true,
            current_status: "active",
            status_version: 1,
            auth_sync_status: "pending",
          },
          error: null,
        }),
        releaseStatusLease: async ({ authSynced }) => {
          releaseCalls.push({ authSynced });
          return { data: { released: true }, error: null };
        },
      },
      {
        actorId,
        actorEmail: "admin@atomsdemo.dev",
        targetUserId: targetId,
        action: "disable",
        reason: "fault injection",
      }
    );

    expect(authCalls).toEqual([
      [targetId, "876000h"],
      [targetId, "none"],
    ]);
    expect(releaseCalls).toEqual([{ authSynced: true }]);
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "STATUS_AUDIT_COMMIT_FAILED",
      compensated: true,
    });
  });

  it("NEVER rolls back Auth with a stale pre-read when commit result is uncertain and lease is no longer owned", async () => {
    const authCalls: Array<[string, string]> = [];
    const releaseStatusLease = vi.fn();

    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId, status: "active" }),
          },
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          authCalls.push([uid, duration]);
          return { error: null };
        },
        commitStatusWithAudit: async () => {
          // Simulate response drop AFTER DB committed OR after a newer lease took over
          throw new Error("socket hang up");
        },
        inspectStatusLease: async () => ({
          data: {
            outcome: "ok",
            owns_lease: false,
            current_status: "disabled",
            status_version: 2,
            auth_sync_status: "synced",
          },
          error: null,
        }),
        releaseStatusLease,
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    // Must NOT issue a second updateAuthBan("none") that would clobber committed/newer state!
    expect(authCalls).toEqual([[targetId, "876000h"]]);
    expect(releaseStatusLease).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "STATUS_COMMIT_UNCERTAIN",
      compensated: false,
    });
  });

  it("returns 409 CONCURRENT_MODIFICATION without clobbering Auth when commit detects lease_lost", async () => {
    const authCalls: Array<[string, string]> = [];
    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId, status: "active" }),
          },
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          authCalls.push([uid, duration]);
          return { error: null };
        },
        commitStatusWithAudit: async () => ({
          data: {
            outcome: "lease_lost",
            current_status: "active",
            status_version: 3,
            auth_sync_status: "synced",
          },
          error: null,
        }),
        inspectStatusLease: vi.fn(),
        releaseStatusLease: vi.fn(),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(authCalls).toEqual([[targetId, "876000h"]]);
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      code: "CONCURRENT_MODIFICATION",
    });
  });

  it("reports STATUS_COMPENSATION_FAILED (500) and records pending sync when both commit and Auth reconcile fail", async () => {
    const releaseCalls: Array<{ authSynced: boolean }> = [];
    let authAttempt = 0;

    const result = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId, status: "active" }),
          },
          error: null,
        }),
        updateAuthBan: async () => {
          authAttempt += 1;
          return authAttempt === 1 ? { error: null } : { error: { message: "auth timeout" } };
        },
        commitStatusWithAudit: async () => ({
          data: null,
          error: { message: "db error" },
        }),
        inspectStatusLease: async () => ({
          data: {
            outcome: "ok",
            owns_lease: true,
            current_status: "active",
            status_version: 1,
            auth_sync_status: "pending",
          },
          error: null,
        }),
        releaseStatusLease: async ({ authSynced }) => {
          releaseCalls.push({ authSynced });
          return { data: { released: true }, error: null };
        },
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(releaseCalls).toEqual([{ authSynced: false }]);
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "STATUS_COMPENSATION_FAILED",
      compensated: false,
    });
  });

  it("handles normal commit and idempotent repeat without duplicating audit rows", async () => {
    const disabledProfile = makeProfile({ id: targetId, status: "disabled" });
    const audit: AdminAuditLogRecord = {
      id: "33333333-3333-4333-8333-333333333333",
      actor_id: actorId,
      actor_email: "admin@atomsdemo.dev",
      target_user_id: targetId,
      target_email: "target@atomsdemo.dev",
      action: "disable_user",
      reason: "policy",
      metadata: { previous_status: "active", next_status: "disabled" },
      created_at: "2026-01-01T00:00:00.000Z",
    };

    const changed = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "active",
            status_version: 1,
            user: makeProfile({ id: targetId }),
          },
          error: null,
        }),
        updateAuthBan: async () => ({ error: null }),
        commitStatusWithAudit: async () => ({
          data: { outcome: "updated", user: disabledProfile, audit },
          error: null,
        }),
        inspectStatusLease: vi.fn(),
        releaseStatusLease: vi.fn(),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );
    expect(changed).toMatchObject({ ok: true, status: 200, changed: true, audit });

    const idempotent = await executeAdminUserStatusChange(
      {
        beginStatusOp: async () => ({
          data: {
            outcome: "acquired",
            op_token: opToken,
            current_status: "disabled",
            status_version: 2,
            user: disabledProfile,
          },
          error: null,
        }),
        updateAuthBan: async () => ({ error: null }),
        commitStatusWithAudit: async () => ({
          data: { outcome: "no_change", user: disabledProfile, audit: null },
          error: null,
        }),
        inspectStatusLease: vi.fn(),
        releaseStatusLease: vi.fn(),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );
    expect(idempotent).toMatchObject({ ok: true, status: 200, changed: false, audit: null });
  });
});

describe("Opaque session-bound single-use password recovery", () => {
  const uid = "11111111-1111-4111-8111-111111111111";
  const sessionId = "sess-aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

  it("generates opaque 256-bit random tokens with SHA-256 hashing independent of any service API keys", () => {
    const t1 = generateOpaqueRecoveryToken();
    const t2 = generateOpaqueRecoveryToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
    expect(hashRecoveryToken(t1)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashRecoveryToken(t1)).toBe(hashRecoveryToken(t1));
    expect(hashRecoveryToken(t1)).not.toBe(hashRecoveryToken(t2));
  });

  it("extracts session_id and detects recovery AMR claim accurately on JWTs", () => {
    const makeJwt = (payload: Record<string, unknown>) =>
      [
        Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
        Buffer.from(JSON.stringify(payload)).toString("base64url"),
        "sig",
      ].join(".");

    expect(
      extractSessionIdFromAccessToken(makeJwt({ sub: uid, session_id: sessionId }))
    ).toBe(sessionId);
    expect(extractSessionIdFromAccessToken(makeJwt({ sub: uid }))).toBeNull();
    expect(extractSessionIdFromAccessToken("not-a-jwt")).toBeNull();

    expect(hasRecoveryAmrClaim(makeJwt({ amr: [{ method: "recovery", timestamp: 1 }] }))).toBe(
      true
    );
    expect(hasRecoveryAmrClaim(makeJwt({ amr: [{ method: "password", timestamp: 1 }] }))).toBe(
      false
    );
    expect(hasRecoveryAmrClaim(null)).toBe(false);
  });

  it("preserves retry state on weak password or upstream error, and atomically enforces single-use / expiry / concurrency / session binding", async () => {
    const rawToken = generateOpaqueRecoveryToken();

    // 1. Short password fails validation BEFORE claiming token
    const claimBeforeVal = vi.fn();
    const weakRes = await executeCompleteRecovery(
      {
        claimSession: claimBeforeVal,
        updatePassword: vi.fn(),
        consumeSession: vi.fn(),
        releaseSession: vi.fn(),
      },
      { rawToken, userId: uid, sessionId, password: "short" }
    );
    expect(claimBeforeVal).not.toHaveBeenCalled();
    expect(weakRes).toMatchObject({ ok: false, status: 400, code: "WEAK_PASSWORD", clearCookie: false, retryable: true });

    // 2. Upstream password error (e.g. same_password) releases claim back to active so user can retry
    const releaseSpy = vi.fn(async () => ({ data: { released: true }, error: null }));
    const consumeSpy = vi.fn(async () => ({ data: { consumed: true }, error: null }));
    const samePwdRes = await executeCompleteRecovery(
      {
        claimSession: async () => ({
          data: { outcome: "claimed", id: "rec-1", expires_at: "2099-01-01T00:00:00Z" },
          error: null,
        }),
        updatePassword: async () => ({
          error: { code: "same_password", message: "New password should be different from the old password" },
        }),
        consumeSession: consumeSpy,
        releaseSession: releaseSpy,
      },
      { rawToken, userId: uid, sessionId, password: "OldPassword!123" }
    );
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(consumeSpy).not.toHaveBeenCalled();
    expect(samePwdRes).toMatchObject({ ok: false, status: 400, clearCookie: false, retryable: true });

    // 3. Successful completion consumes token atomically and clears cookie
    const okRes = await executeCompleteRecovery(
      {
        claimSession: async () => ({
          data: { outcome: "claimed", id: "rec-1", expires_at: "2099-01-01T00:00:00Z" },
          error: null,
        }),
        updatePassword: async () => ({ error: null }),
        consumeSession: consumeSpy,
        releaseSession: releaseSpy,
      },
      { rawToken, userId: uid, sessionId, password: "BrandNewPass!456" }
    );
    expect(consumeSpy).toHaveBeenCalledTimes(1);
    expect(okRes).toEqual({ ok: true, status: 200, clearCookie: true });

    // 4. Replay of consumed token, expired token, session mismatch, and concurrent double-completion
    const updateNeverCalled = vi.fn();
    for (const [outcome, expectedStatus, expectedCode] of [
      ["consumed", 403, "RECOVERY_ALREADY_USED"],
      ["expired", 403, "RECOVERY_EXPIRED"],
      ["session_mismatch", 403, "RECOVERY_SESSION_REQUIRED"],
      ["in_progress", 409, "RECOVERY_IN_PROGRESS"],
    ] as const) {
      const res = await executeCompleteRecovery(
        {
          claimSession: async () => ({ data: { outcome }, error: null }),
          updatePassword: updateNeverCalled,
          consumeSession: vi.fn(),
          releaseSession: vi.fn(),
        },
        { rawToken, userId: uid, sessionId, password: "BrandNewPass!789" }
      );
      expect(res).toMatchObject({ ok: false, status: expectedStatus, code: expectedCode });
    }
    expect(updateNeverCalled).not.toHaveBeenCalled();
  });
});
