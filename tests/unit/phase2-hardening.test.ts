import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { resolveActiveAuthenticatedContext } from "@/lib/auth/server-auth";
import { executeAdminUserStatusChange } from "@/lib/admin/user-status-service";
import {
  createRecoveryCookieValue,
  hasRecoveryAmrClaim,
  verifyRecoveryCookieValue,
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
      getSession: async () => ({ supabase: MOCK_SUPABASE, user }),
      lookupProfile: async () => ({ ok: false, reason: "query_error" }),
    });
    expect(resErr).toMatchObject({
      ok: false,
      status: 503,
      code: "ACCOUNT_STATUS_UNAVAILABLE",
    });

    const resThrow = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user }),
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
      getSession: async () => ({ supabase: MOCK_SUPABASE, user }),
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
      getSession: async () => ({ supabase: MOCK_SUPABASE, user }),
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
      getSession: async () => ({ supabase: MOCK_SUPABASE, user: null, banned: true }),
      lookupProfile: async () => ({ ok: true, profile: makeProfile() }),
    });
    expect(banned).toMatchObject({
      ok: false,
      status: 403,
      code: "ACCOUNT_DISABLED",
    });

    const active = await resolveActiveAuthenticatedContext({
      getSession: async () => ({ supabase: MOCK_SUPABASE, user }),
      lookupProfile: async () => ({
        ok: true,
        profile: makeProfile({ id: user.id, status: "active" }),
      }),
    });
    expect(active.ok).toBe(true);
  });
});

describe("Admin user status + audit consistency (fault injection)", () => {
  const actorId = "11111111-1111-4111-8111-111111111111";
  const targetId = "22222222-2222-4222-8222-222222222222";

  it("stops before DB RPC when Supabase Auth ban update fails", async () => {
    const commitRpc = vi.fn();
    const result = await executeAdminUserStatusChange(
      {
        getTargetProfile: async () => ({ data: makeProfile({ id: targetId }), error: null }),
        updateAuthBan: async () => ({ error: { message: "auth upstream 500" } }),
        commitStatusWithAuditRpc: commitRpc,
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(commitRpc).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "AUTH_UPDATE_FAILED",
    });
  });

  it("compensates Supabase Auth ban and returns 500 (never 200) when atomic DB+audit RPC fails", async () => {
    const authCalls: Array<[string, string]> = [];
    const result = await executeAdminUserStatusChange(
      {
        getTargetProfile: async () => ({
          data: makeProfile({ id: targetId, status: "active" }),
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          authCalls.push([uid, duration]);
          return { error: null };
        },
        commitStatusWithAuditRpc: async () => ({
          data: null,
          error: { message: "simulated audit constraint failure" },
        }),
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
      [targetId, "none"], // Compensating rollback back to active!
    ]);
    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "STATUS_AUDIT_COMMIT_FAILED",
      compensated: true,
    });
  });

  it("reports STATUS_COMPENSATION_FAILED (500, never 200) when both RPC and Auth rollback fail", async () => {
    let call = 0;
    const result = await executeAdminUserStatusChange(
      {
        getTargetProfile: async () => ({
          data: makeProfile({ id: targetId, status: "active" }),
          error: null,
        }),
        updateAuthBan: async () => {
          call += 1;
          return call === 1 ? { error: null } : { error: { message: "rollback timeout" } };
        },
        commitStatusWithAuditRpc: async () => ({
          data: null,
          error: { message: "db error" },
        }),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(result).toMatchObject({
      ok: false,
      status: 500,
      code: "STATUS_COMPENSATION_FAILED",
      compensated: false,
    });
  });

  it("reverts Auth ban if target was concurrently promoted to admin before RPC lock", async () => {
    const authCalls: Array<[string, string]> = [];
    const result = await executeAdminUserStatusChange(
      {
        getTargetProfile: async () => ({
          data: makeProfile({ id: targetId, role: "user", status: "active" }),
          error: null,
        }),
        updateAuthBan: async (uid, duration) => {
          authCalls.push([uid, duration]);
          return { error: null };
        },
        commitStatusWithAuditRpc: async () => ({
          data: { outcome: "cannot_modify_admin" },
          error: null,
        }),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );

    expect(authCalls).toEqual([
      [targetId, "876000h"],
      [targetId, "none"],
    ]);
    expect(result).toMatchObject({
      ok: false,
      status: 403,
      code: "CANNOT_MODIFY_ADMIN",
    });
  });

  it("handles idempotent retries without duplicating audit logs and returns audit on state change", async () => {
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
        getTargetProfile: async () => ({ data: makeProfile({ id: targetId }), error: null }),
        updateAuthBan: async () => ({ error: null }),
        commitStatusWithAuditRpc: async () => ({
          data: { outcome: "updated", user: disabledProfile, audit },
          error: null,
        }),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );
    expect(changed).toMatchObject({ ok: true, status: 200, changed: true, audit });

    const idempotent = await executeAdminUserStatusChange(
      {
        getTargetProfile: async () => ({ data: disabledProfile, error: null }),
        updateAuthBan: async () => ({ error: null }),
        commitStatusWithAuditRpc: async () => ({
          data: { outcome: "no_change", user: disabledProfile, audit: null },
          error: null,
        }),
      },
      { actorId, actorEmail: "admin@atomsdemo.dev", targetUserId: targetId, action: "disable" }
    );
    expect(idempotent).toMatchObject({ ok: true, status: 200, changed: false, audit: null });
  });
});

describe("Tamper-proof password recovery session cookie & AMR helper", () => {
  const secret = "test-signing-secret-with-sufficient-entropy-0123456789";
  const uid = "11111111-1111-4111-8111-111111111111";

  it("verifies valid recovery cookies and rejects tampered, wrong-user, or expired tokens", () => {
    const now = 1_700_000_000_000;
    const cookie = createRecoveryCookieValue(uid, secret, now, 600);

    expect(verifyRecoveryCookieValue(cookie, uid, secret, now + 1000)).toEqual({
      valid: true,
    });
    expect(
      verifyRecoveryCookieValue(cookie, "99999999-9999-4999-8999-999999999999", secret, now + 1000)
    ).toEqual({ valid: false, reason: "uid_mismatch" });
    expect(verifyRecoveryCookieValue(cookie, uid, secret, now + 601_000)).toEqual({
      valid: false,
      reason: "expired",
    });

    const [encoded, sig] = cookie.split(".");
    const tamperedSig = `${encoded}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect(verifyRecoveryCookieValue(tamperedSig, uid, secret, now + 1000)).toEqual({
      valid: false,
      reason: "invalid_signature",
    });
    expect(verifyRecoveryCookieValue(null, uid, secret, now)).toEqual({
      valid: false,
      reason: "missing",
    });
  });

  it("detects recovery AMR claim accurately on JWTs", () => {
    const makeJwt = (payload: Record<string, unknown>) =>
      [
        Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
        Buffer.from(JSON.stringify(payload)).toString("base64url"),
        "sig",
      ].join(".");

    expect(hasRecoveryAmrClaim(makeJwt({ amr: [{ method: "recovery", timestamp: 1 }] }))).toBe(
      true
    );
    expect(hasRecoveryAmrClaim(makeJwt({ amr: [{ method: "password", timestamp: 1 }] }))).toBe(
      false
    );
    expect(hasRecoveryAmrClaim(makeJwt({ sub: uid }))).toBe(false);
    expect(hasRecoveryAmrClaim(null)).toBe(false);
  });
});
