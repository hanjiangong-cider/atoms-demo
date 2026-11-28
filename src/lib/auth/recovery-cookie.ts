import crypto from "node:crypto";

export const RECOVERY_COOKIE_NAME = "atoms_recovery_session";
export const RECOVERY_TTL_SECONDS = 10 * 60; // 10 minutes

export function getRecoverySigningSecret(): string {
  const secret =
    process.env.AUTH_RECOVERY_COOKIE_SECRET ||
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.MODEL_API_KEY;

  if (!secret || secret.trim().length < 16) {
    throw new Error("Missing server signing secret for recovery session cookie.");
  }
  return secret.trim();
}

interface RecoveryTokenPayload {
  uid: string;
  exp: number;
  nonce: string;
}

function signPayload(encodedPayload: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`atoms-recovery-v1:${encodedPayload}`)
    .digest("base64url");
}

export function createRecoveryCookieValue(
  userId: string,
  secret: string,
  nowMs = Date.now(),
  ttlSeconds = RECOVERY_TTL_SECONDS
): string {
  const payload: RecoveryTokenPayload = {
    uid: userId,
    exp: Math.floor(nowMs / 1000) + ttlSeconds,
    nonce: crypto.randomBytes(12).toString("base64url"),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = signPayload(encoded, secret);
  return `${encoded}.${sig}`;
}

export function verifyRecoveryCookieValue(
  rawCookie: string | null | undefined,
  expectedUserId: string,
  secret: string,
  nowMs = Date.now()
): { valid: true } | { valid: false; reason: "missing" | "malformed" | "invalid_signature" | "uid_mismatch" | "expired" } {
  if (!rawCookie || typeof rawCookie !== "string") {
    return { valid: false, reason: "missing" };
  }

  const parts = rawCookie.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: "malformed" };
  }

  const [encoded, providedSig] = parts;
  const expectedSig = signPayload(encoded, secret);

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: "invalid_signature" };
  }

  let parsed: RecoveryTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as RecoveryTokenPayload;
  } catch {
    return { valid: false, reason: "malformed" };
  }

  if (
    typeof parsed.uid !== "string" ||
    typeof parsed.exp !== "number" ||
    !Number.isFinite(parsed.exp)
  ) {
    return { valid: false, reason: "malformed" };
  }

  if (parsed.uid !== expectedUserId) {
    return { valid: false, reason: "uid_mismatch" };
  }

  if (Math.floor(nowMs / 1000) > parsed.exp) {
    return { valid: false, reason: "expired" };
  }

  return { valid: true };
}

/**
 * Checks whether a Supabase JWT access token contains an authentication method reference
 * (`amr`) proving the session was established via a password recovery flow.
 */
export function hasRecoveryAmrClaim(accessToken: string | null | undefined): boolean {
  if (!accessToken || typeof accessToken !== "string") return false;
  const parts = accessToken.split(".");
  if (parts.length !== 3 || !parts[1]) return false;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { amr?: Array<{ method?: string }> };
    if (!Array.isArray(payload.amr)) return false;
    return payload.amr.some((entry) => entry?.method === "recovery");
  } catch {
    return false;
  }
}

export function recoveryCookieOptions(isSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecure,
    path: "/",
    maxAge: RECOVERY_TTL_SECONDS,
  };
}

export function clearRecoveryCookieOptions(isSecure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecure,
    path: "/",
    maxAge: 0,
  };
}
