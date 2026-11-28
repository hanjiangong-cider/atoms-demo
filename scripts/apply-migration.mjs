#!/usr/bin/env node
/**
 * Applies SQL migrations in supabase/migrations/ to the configured Supabase project
 * using the Supabase Management API (SUPABASE_ACCESS_TOKEN + NEXT_PUBLIC_SUPABASE_URL).
 * Never prints secret tokens or keys.
 */

import fs from "node:fs";
import path from "node:path";

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

const cwd = process.cwd();
const localEnv = loadEnvFile(path.join(cwd, ".env.local"));
const accessToken = process.env.SUPABASE_ACCESS_TOKEN || localEnv.SUPABASE_ACCESS_TOKEN;
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || localEnv.NEXT_PUBLIC_SUPABASE_URL;

if (!accessToken || !supabaseUrl) {
  console.error("Missing SUPABASE_ACCESS_TOKEN or NEXT_PUBLIC_SUPABASE_URL in environment / .env.local");
  process.exit(1);
}

let projectRef = "";
try {
  const host = new URL(supabaseUrl).hostname;
  projectRef = host.split(".")[0] || "";
} catch {
  console.error("Invalid NEXT_PUBLIC_SUPABASE_URL format");
  process.exit(1);
}

if (!projectRef) {
  console.error("Could not extract Supabase project ref from NEXT_PUBLIC_SUPABASE_URL");
  process.exit(1);
}

const migrationsDir = path.join(cwd, "supabase", "migrations");
const sqlFiles = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

if (sqlFiles.length === 0) {
  console.log("No SQL migration files found.");
  process.exit(0);
}

for (const file of sqlFiles) {
  const fullPath = path.join(migrationsDir, file);
  const query = fs.readFileSync(fullPath, "utf8");
  console.log(`Applying migration: ${file} -> project ${projectRef}`);
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    const body = await res.text();
    console.error(`Migration ${file} failed (HTTP ${res.status}): ${body.slice(0, 500)}`);
    process.exit(1);
  }
  console.log(`Migration ${file} applied successfully (HTTP ${res.status}).`);
}
