#!/usr/bin/env node
/**
 * Configures Supabase Auth redirect allowlist (explicit trusted origins & exact callback paths),
 * enables manual linking for anonymous-to-email guest upgrades, and (when RESEND_API_KEY +
 * RESEND_FROM_EMAIL are provided) configures Resend Custom SMTP via Supabase Management API.
 *
 * Reads existing config first so unrelated settings / existing SMTP config are preserved.
 * Never prints any secret keys or tokens.
 */

import fs from "node:fs";
import path from "node:path";

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    result[k] = v;
  }
  return result;
}

function normalizeOrigin(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (
      parsed.protocol === "http:" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "127.0.0.1"
    ) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

const localEnv = loadEnvFile(path.join(process.cwd(), ".env.local"));
const accessToken = process.env.SUPABASE_ACCESS_TOKEN || localEnv.SUPABASE_ACCESS_TOKEN;
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const productionOrigin = "https://atoms-demo-eta-virid.vercel.app";
const appUrl =
  normalizeOrigin(process.env.NEXT_PUBLIC_APP_URL || localEnv.NEXT_PUBLIC_APP_URL) ||
  productionOrigin;
const extraOriginsRaw =
  process.env.ALLOWED_AUTH_ORIGINS || localEnv.ALLOWED_AUTH_ORIGINS || "";
const resendKey = process.env.RESEND_API_KEY || localEnv.RESEND_API_KEY;
const resendFromEmail = process.env.RESEND_FROM_EMAIL || localEnv.RESEND_FROM_EMAIL;
const resendFromName =
  process.env.RESEND_FROM_NAME || localEnv.RESEND_FROM_NAME || "Atoms Demo";

if (!accessToken || !supabaseUrl) {
  console.error("Missing SUPABASE_ACCESS_TOKEN or NEXT_PUBLIC_SUPABASE_URL.");
  process.exit(1);
}

const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
const authConfigEndpoint = `https://api.supabase.com/v1/projects/${projectRef}/config/auth`;

// Read existing Supabase Auth config first so we preserve existing custom settings safely
const existingRes = await fetch(authConfigEndpoint, {
  method: "GET",
  headers: {
    Authorization: `Bearer ${accessToken}`,
  },
});
if (!existingRes.ok) {
  const txt = await existingRes.text();
  console.error(
    `Failed to read existing Supabase Auth config (HTTP ${existingRes.status}): ${txt.slice(0, 300)}`
  );
  process.exit(1);
}
const existingConfig = await existingRes.json();

// Build explicit, non-wildcard trusted origins
const trustedOrigins = new Set([
  productionOrigin,
  appUrl,
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:3100",
]);

for (const part of extraOriginsRaw.split(",")) {
  const normalized = normalizeOrigin(part);
  if (normalized) {
    trustedOrigins.add(normalized);
  }
}

// Preserve any existing exact-path allowlist entries (rejecting wildcards like * or **)
const exactPaths = ["/auth/callback", "/auth/reset-password"];
const finalAllowList = new Set();

for (const origin of trustedOrigins) {
  for (const p of exactPaths) {
    finalAllowList.add(`${origin}${p}`);
  }
}

const existingEntries = String(existingConfig.uri_allow_list || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

for (const entry of existingEntries) {
  if (entry.includes("*")) {
    continue; // Explicitly drop wildcard patterns such as atoms-demo-*.vercel.app/** or /**
  }
  try {
    const parsed = new URL(entry);
    if (trustedOrigins.has(parsed.origin) && exactPaths.includes(parsed.pathname)) {
      finalAllowList.add(`${parsed.origin}${parsed.pathname}`);
    }
  } catch {
    // Ignore invalid entries
  }
}

const patchBody = {
  site_url: appUrl,
  uri_allow_list: [...finalAllowList].join(","),
  external_email_enabled: true,
  external_anonymous_users_enabled: true,
  security_manual_linking_enabled: true,
  // Required for anonymous-to-email updateUser({ email }) (avoids Supabase Auth #2847 where empty old email "" fails double-confirm validation)
  mailer_secure_email_change_enabled: false,
  mailer_autoconfirm: false,
};

if (resendKey && resendFromEmail) {
  patchBody.smtp_host = "smtp.resend.com";
  patchBody.smtp_port = "465";
  patchBody.smtp_user = "resend";
  patchBody.smtp_pass = resendKey;
  patchBody.smtp_admin_email = resendFromEmail;
  patchBody.smtp_sender_name = resendFromName;
  console.log(`Configuring Supabase Auth callbacks + manual linking + Resend Custom SMTP (${resendFromEmail})...`);
} else {
  console.log(
    "Configuring Supabase Auth callbacks + manual linking only (RESEND_API_KEY or RESEND_FROM_EMAIL not set; preserving existing SMTP settings)."
  );
}

const res = await fetch(authConfigEndpoint, {
  method: "PATCH",
  headers: {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(patchBody),
});

if (!res.ok) {
  const txt = await res.text();
  console.error(`Supabase Auth config update failed (HTTP ${res.status}): ${txt.slice(0, 300)}`);
  process.exit(1);
}

const updated = await res.json();
console.log("Supabase Auth config updated:", {
  site_url: updated.site_url,
  uri_allow_list: updated.uri_allow_list,
  external_email_enabled: updated.external_email_enabled,
  external_anonymous_users_enabled: updated.external_anonymous_users_enabled,
  security_manual_linking_enabled: updated.security_manual_linking_enabled,
  mailer_secure_email_change_enabled: updated.mailer_secure_email_change_enabled,
  mailer_autoconfirm: updated.mailer_autoconfirm,
  smtp_host: updated.smtp_host || null,
  smtp_admin_email: updated.smtp_admin_email || null,
});
