#!/usr/bin/env node
/**
 * Configures Supabase Auth redirect allowlist and (when RESEND_API_KEY + RESEND_FROM_EMAIL
 * are provided) Resend Custom SMTP via Supabase Management API.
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

const localEnv = loadEnvFile(path.join(process.cwd(), ".env.local"));
const accessToken = process.env.SUPABASE_ACCESS_TOKEN || localEnv.SUPABASE_ACCESS_TOKEN;
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const appUrl =
  process.env.NEXT_PUBLIC_APP_URL ||
  localEnv.NEXT_PUBLIC_APP_URL ||
  "https://atoms-demo-eta-virid.vercel.app";
const resendKey = process.env.RESEND_API_KEY || localEnv.RESEND_API_KEY;
const resendFromEmail = process.env.RESEND_FROM_EMAIL || localEnv.RESEND_FROM_EMAIL;
const resendFromName =
  process.env.RESEND_FROM_NAME || localEnv.RESEND_FROM_NAME || "Atoms Demo";

if (!accessToken || !supabaseUrl) {
  console.error("Missing SUPABASE_ACCESS_TOKEN or NEXT_PUBLIC_SUPABASE_URL.");
  process.exit(1);
}

const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
const allowList = [
  `${appUrl.replace(/\/$/, "")}/**`,
  "https://atoms-demo-eta-virid.vercel.app/**",
  "https://atoms-demo-*.vercel.app/**",
  "http://localhost:3000/**",
  "http://127.0.0.1:3000/**",
  "http://127.0.0.1:3100/**",
];

const patchBody = {
  site_url: appUrl.replace(/\/$/, ""),
  uri_allow_list: [...new Set(allowList)].join(","),
  external_email_enabled: true,
  external_anonymous_users_enabled: true,
  mailer_autoconfirm: false,
};

if (resendKey && resendFromEmail) {
  patchBody.smtp_host = "smtp.resend.com";
  patchBody.smtp_port = "465";
  patchBody.smtp_user = "resend";
  patchBody.smtp_pass = resendKey;
  patchBody.smtp_admin_email = resendFromEmail;
  patchBody.smtp_sender_name = resendFromName;
  console.log(`Configuring Supabase Auth callbacks + Resend Custom SMTP (${resendFromEmail})...`);
} else {
  console.log(
    "Configuring Supabase Auth callbacks only (RESEND_API_KEY or RESEND_FROM_EMAIL not set; skipping Custom SMTP)."
  );
}

const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/config/auth`, {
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
  mailer_autoconfirm: updated.mailer_autoconfirm,
  smtp_host: updated.smtp_host || null,
  smtp_admin_email: updated.smtp_admin_email || null,
});
