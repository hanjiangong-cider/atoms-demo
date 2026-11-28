export type ProjectFiles = Record<string, string>;

export type RunStatus = "running" | "completed" | "incomplete" | "failed" | "interrupted";

export interface ProjectRecord {
  id: string;
  user_id: string;
  name: string;
  current_version_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProjectListItem extends ProjectRecord {
  version_count: number;
  latest_summary: string | null;
}

export interface VersionRecord {
  id: string;
  project_id: string;
  version_number: number;
  files: ProjectFiles;
  summary: string;
  parent_version_id: string | null;
  restored_from_version_id: string | null;
  run_id: string | null;
  created_at: string;
}

export interface VersionSummary {
  id: string;
  project_id: string;
  version_number: number;
  summary: string;
  parent_version_id: string | null;
  restored_from_version_id: string | null;
  run_id: string | null;
  created_at: string;
}

export interface RunRecord {
  id: string;
  project_id: string;
  user_id: string;
  request_id: string;
  base_version_id: string | null;
  status: RunStatus;
  saved_version_id: string | null;
  error_code: string | null;
  error_message: string | null;
  duration_ms: number | null;
  usage: Record<string, unknown> | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
}

export interface MessageRecord {
  id: string;
  project_id: string;
  run_id: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  parts: unknown[];
  created_at: string;
}

export interface QuotaStatus {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
}

export interface ProjectDetailResponse {
  project: ProjectRecord;
  currentVersion: VersionRecord | null;
  versions: VersionSummary[];
  messages: MessageRecord[];
  latestRun: RunRecord | null;
  activeRun: RunRecord | null;
  quota: QuotaStatus;
}

export type SaveStatus =
  | "idle"
  | "saving"
  | "saved"
  | "failed"
  | "incomplete"
  | "interrupted";

export type PreviewStatus =
  | "loading"
  | "ready"
  | "error"
  | "unreachable";

export interface RunStreamEventData {
  runId: string;
  status: RunStatus;
  savedVersionId?: string | null;
  versionNumber?: number | null;
  versionSummary?: string | null;
  files?: ProjectFiles | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  quota?: QuotaStatus;
}

export type AccountRole = "user" | "admin";
export type AccountStatus = "active" | "disabled";

export interface UserProfileRecord {
  id: string;
  email: string | null;
  is_anonymous: boolean;
  email_confirmed_at: string | null;
  role: AccountRole;
  status: AccountStatus;
  disabled_at: string | null;
  disabled_by: string | null;
  disabled_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface CurrentAccountInfo {
  id: string;
  email: string | null;
  pendingEmail: string | null;
  isAnonymous: boolean;
  emailVerified: boolean;
  role: AccountRole;
  status: AccountStatus;
  disabledReason: string | null;
  createdAt: string;
}

export interface AdminAuditLogRecord {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  target_user_id: string;
  target_email: string | null;
  action: "disable_user" | "restore_user" | "bootstrap_admin";
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AdminUsersListResponse {
  users: UserProfileRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
