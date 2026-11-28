#!/usr/bin/env node
/**
 * Controlled bootstrap script for initializing the first admin account.
 * Promotes ONLY the explicitly specified verified, non-anonymous email account.
 * Never grants admin privileges to arbitrary users.
 *
 * Usage:
 *   node scripts/bootstrap-admin.mjs --email admin@example.com
 *   # or with ADMIN_BOOTSTRAP_EMAIL set in .env.local / environment:
 *   npm run admin:bootstrap
 */

import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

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
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;
const secretKey =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  localEnv.SUPABASE_SECRET_KEY ||
  localEnv.SUPABASE_SERVICE_ROLE_KEY;

let targetEmail =
  process.env.ADMIN_BOOTSTRAP_EMAIL || localEnv.ADMIN_BOOTSTRAP_EMAIL || "";
const emailArgIdx = process.argv.indexOf("--email");
if (emailArgIdx !== -1 && process.argv[emailArgIdx + 1]) {
  targetEmail = process.argv[emailArgIdx + 1];
}
targetEmail = targetEmail.trim().toLowerCase();

if (!supabaseUrl || !secretKey) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY.");
  process.exit(1);
}

if (!targetEmail || !targetEmail.includes("@")) {
  console.error(
    "Missing target admin email. Pass --email <verified-email> or set ADMIN_BOOTSTRAP_EMAIL."
  );
  process.exit(1);
}

const admin = createClient(supabaseUrl, secretKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data: profile, error: lookupErr } = await admin
  .from("user_profiles")
  .select("*")
  .ilike("email", targetEmail)
  .maybeSingle();

if (lookupErr) {
  console.error(`Failed to query user_profiles: ${lookupErr.message}`);
  process.exit(1);
}

if (!profile) {
  console.error(
    `No registered user found for ${targetEmail}. Please sign up and verify the email first.`
  );
  process.exit(1);
}

if (profile.is_anonymous || !profile.email_confirmed_at) {
  console.error(
    `Refusing to promote ${targetEmail}: account must be a non-anonymous, email-verified user.`
  );
  process.exit(1);
}

if (profile.status === "disabled") {
  console.error(`Refusing to promote ${targetEmail}: account is currently disabled.`);
  process.exit(1);
}

if (profile.role === "admin") {
  console.log(`User ${profile.email} (${profile.id}) is already an admin.`);
  process.exit(0);
}

const { error: updateErr } = await admin
  .from("user_profiles")
  .update({ role: "admin", updated_at: new Date().toISOString() })
  .eq("id", profile.id);

if (updateErr) {
  console.error(`Failed to promote admin: ${updateErr.message}`);
  process.exit(1);
}

const { error: auditErr } = await admin.from("admin_audit_logs").insert({
  actor_id: profile.id,
  actor_email: profile.email,
  target_user_id: profile.id,
  target_email: profile.email,
  action: "bootstrap_admin",
  reason: "Controlled bootstrap via scripts/bootstrap-admin.mjs",
  metadata: { source: "cli_bootstrap" },
});

if (auditErr) {
  console.warn(`Admin promoted, but audit log insert failed: ${auditErr.message}`);
}

console.log(`Successfully promoted verified user ${profile.email} (${profile.id}) to admin.`);
