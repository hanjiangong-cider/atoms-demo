#!/usr/bin/env node
/**
 * Controlled bootstrap script for initializing the first admin account.
 * Atomically promotes ONLY the explicitly specified verified, non-anonymous email account
 * and writes a matching bootstrap_admin audit record inside a single Postgres transaction.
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

const { data, error } = await admin.rpc("admin_bootstrap_with_audit", {
  p_target_email: targetEmail,
  p_reason: "Controlled bootstrap via scripts/bootstrap-admin.mjs",
});

if (error || !data) {
  console.error(
    `Atomic admin bootstrap failed (role and audit log unchanged): ${error?.message || "no response"}`
  );
  process.exit(1);
}

switch (data.outcome) {
  case "not_found":
    console.error(
      `No registered user found for ${targetEmail}. Please sign up and verify the email first.`
    );
    process.exit(1);
  case "not_verified":
    console.error(
      `Refusing to promote ${targetEmail}: account must be a non-anonymous, email-verified user.`
    );
    process.exit(1);
  case "disabled":
    console.error(`Refusing to promote ${targetEmail}: account is currently disabled.`);
    process.exit(1);
  case "already_admin":
    console.log(
      `User ${data.user?.email} (${data.user?.id}) is already an admin (no changes made).`
    );
    process.exit(0);
  case "promoted":
    console.log(
      `Successfully promoted verified user ${data.user?.email} (${data.user?.id}) to admin with audit record ${data.audit?.id}.`
    );
    process.exit(0);
  default:
    console.error(`Unexpected bootstrap outcome: ${JSON.stringify(data)}`);
    process.exit(1);
}
