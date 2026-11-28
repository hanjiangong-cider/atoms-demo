-- Atoms Demo Phase 2 migration:
-- 1. user_profiles (synced from auth.users, stores role & account status)
-- 2. admin_audit_logs (tracks admin disable/restore/bootstrap actions)
-- 3. RLS policies & active-account enforcement across existing project tables

create table if not exists public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  is_anonymous boolean not null default true,
  email_confirmed_at timestamptz,
  role text not null default 'user' check (role in ('user', 'admin')),
  status text not null default 'active' check (status in ('active', 'disabled')),
  disabled_at timestamptz,
  disabled_by uuid references auth.users(id) on delete set null,
  disabled_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  target_user_id uuid not null references auth.users(id) on delete cascade,
  target_email text,
  action text not null check (action in ('disable_user', 'restore_user', 'bootstrap_admin')),
  reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists user_profiles_email_lower_idx
  on public.user_profiles (lower(email));
create index if not exists user_profiles_created_idx
  on public.user_profiles (created_at desc);
create index if not exists user_profiles_role_status_idx
  on public.user_profiles (role, status);
create index if not exists admin_audit_logs_created_idx
  on public.admin_audit_logs (created_at desc);
create index if not exists admin_audit_logs_target_idx
  on public.admin_audit_logs (target_user_id, created_at desc);

-- Sync auth.users -> public.user_profiles without ever overwriting role or status
create or replace function public.sync_user_profile_from_auth()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.user_profiles (
    id,
    email,
    is_anonymous,
    email_confirmed_at,
    created_at,
    updated_at
  )
  values (
    new.id,
    new.email,
    coalesce(new.is_anonymous, new.email is null),
    new.email_confirmed_at,
    coalesce(new.created_at, now()),
    now()
  )
  on conflict (id) do update
  set email = excluded.email,
      is_anonymous = excluded.is_anonymous,
      email_confirmed_at = excluded.email_confirmed_at,
      updated_at = now();

  return new;
end;
$$;

drop trigger if exists on_auth_user_synced on auth.users;
create trigger on_auth_user_synced
  after insert or update of email, email_confirmed_at, is_anonymous
  on auth.users
  for each row
  execute function public.sync_user_profile_from_auth();

-- Backfill existing auth.users into user_profiles (preserving any existing role/status)
insert into public.user_profiles (
  id,
  email,
  is_anonymous,
  email_confirmed_at,
  created_at,
  updated_at
)
select
  u.id,
  u.email,
  coalesce(u.is_anonymous, u.email is null),
  u.email_confirmed_at,
  coalesce(u.created_at, now()),
  now()
from auth.users u
on conflict (id) do update
set email = excluded.email,
    is_anonymous = excluded.is_anonymous,
    email_confirmed_at = excluded.email_confirmed_at,
    updated_at = now();

-- Helper function to check whether an account is active (not disabled)
create or replace function public.is_active_account(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null
    and not exists (
      select 1
      from public.user_profiles up
      where up.id = p_uid
        and up.status = 'disabled'
    );
$$;

revoke all on function public.is_active_account(uuid) from public;
grant execute on function public.is_active_account(uuid) to authenticated;

-- RLS & least privilege for new tables
alter table public.user_profiles enable row level security;
alter table public.admin_audit_logs enable row level security;

revoke all on public.user_profiles from anon, authenticated;
revoke all on public.admin_audit_logs from anon, authenticated;

-- Grant server-side service_role full access to manage profiles and audit logs
grant all on public.user_profiles to service_role;
grant all on public.admin_audit_logs to service_role;

-- Users can only SELECT their own profile row; never modify role/status or list other users
grant select on public.user_profiles to authenticated;

drop policy if exists user_profiles_select_own on public.user_profiles;
create policy user_profiles_select_own
  on public.user_profiles
  for select
  to authenticated
  using (id = auth.uid());

-- Strengthen existing table SELECT policies so disabled accounts are blocked even at DB RLS layer
drop policy if exists projects_select_own on public.projects;
create policy projects_select_own
  on public.projects
  for select
  to authenticated
  using (user_id = auth.uid() and public.is_active_account(auth.uid()));

drop policy if exists versions_select_own on public.versions;
create policy versions_select_own
  on public.versions
  for select
  to authenticated
  using (
    public.is_active_account(auth.uid())
    and exists (
      select 1
      from public.projects p
      where p.id = versions.project_id
        and p.user_id = auth.uid()
    )
  );

drop policy if exists runs_select_own on public.runs;
create policy runs_select_own
  on public.runs
  for select
  to authenticated
  using (
    user_id = auth.uid()
    and public.is_active_account(auth.uid())
    and exists (
      select 1
      from public.projects p
      where p.id = runs.project_id
        and p.user_id = auth.uid()
    )
  );

drop policy if exists messages_select_own on public.messages;
create policy messages_select_own
  on public.messages
  for select
  to authenticated
  using (
    public.is_active_account(auth.uid())
    and exists (
      select 1
      from public.projects p
      where p.id = messages.project_id
        and p.user_id = auth.uid()
    )
  );

drop policy if exists daily_usage_select_own on public.daily_generation_usage;
create policy daily_usage_select_own
  on public.daily_generation_usage
  for select
  to authenticated
  using (user_id = auth.uid() and public.is_active_account(auth.uid()));
