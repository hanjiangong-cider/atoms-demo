-- Atoms Demo Phase 2 Round 2 forward migration (0004):
-- 1. Cross-instance distributed per-user lease, monotonic status_version, and auth_sync_status
--    on public.user_profiles so concurrent admin disable/restore operations never interleave
--    Supabase Auth ban mutations or perform stale-snapshot compensations.
-- 2. Server-side opaque, session-bound, atomically single-use password_recovery_sessions table
--    and transactional claim/consume/release RPCs (zero dependence on service API keys).
-- Preserves all existing RLS policies, table grants, and RPC permissions from 0001-0003.

-- ============================================================================
-- 1. Cross-Instance Lease & Fenced Admin Status Coordination
-- ============================================================================

alter table public.user_profiles
  add column if not exists status_version bigint not null default 0,
  add column if not exists auth_sync_status text not null default 'synced',
  add column if not exists status_lock_token uuid,
  add column if not exists status_lock_expires_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'user_profiles_auth_sync_status_check'
  ) then
    alter table public.user_profiles
      add constraint user_profiles_auth_sync_status_check
      check (auth_sync_status in ('synced', 'pending'));
  end if;
end $$;

-- Step 1: Acquire an exclusive cross-instance lease on target user_profiles row before touching Supabase Auth
create or replace function public.admin_begin_user_status_op(
  p_actor_id uuid,
  p_target_user_id uuid,
  p_action text,
  p_lease_seconds integer default 15
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.user_profiles%rowtype;
  v_target public.user_profiles%rowtype;
  v_op_token uuid;
  v_lease_secs integer := greatest(least(coalesce(p_lease_seconds, 15), 60), 5);
begin
  if p_action not in ('disable', 'restore') then
    raise exception 'INVALID_ACTION' using errcode = '22023';
  end if;

  if p_actor_id is null or p_target_user_id is null then
    raise exception 'INVALID_USER_ID' using errcode = '22023';
  end if;

  if p_actor_id = p_target_user_id then
    return jsonb_build_object('outcome', 'cannot_modify_self');
  end if;

  select *
  into v_actor
  from public.user_profiles
  where id = p_actor_id;

  if not found or v_actor.is_anonymous or v_actor.role <> 'admin' or v_actor.status <> 'active' then
    return jsonb_build_object('outcome', 'forbidden');
  end if;

  select *
  into v_target
  from public.user_profiles
  where id = p_target_user_id
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_target.role = 'admin' then
    return jsonb_build_object('outcome', 'cannot_modify_admin');
  end if;

  -- Reject overlapping operations on the same target user across instances
  if v_target.status_lock_token is not null
     and v_target.status_lock_expires_at is not null
     and v_target.status_lock_expires_at > now() then
    return jsonb_build_object(
      'outcome', 'in_progress',
      'current_status', v_target.status,
      'status_version', v_target.status_version
    );
  end if;

  v_op_token := gen_random_uuid();

  update public.user_profiles
  set status_lock_token = v_op_token,
      status_lock_expires_at = now() + make_interval(secs => v_lease_secs),
      auth_sync_status = 'pending'
  where id = p_target_user_id
  returning * into v_target;

  return jsonb_build_object(
    'outcome', 'acquired',
    'op_token', v_op_token,
    'current_status', v_target.status,
    'status_version', v_target.status_version,
    'user', to_jsonb(v_target)
  );
end;
$$;

-- Step 2: Fenced atomic commit of user_profiles + admin_audit_logs after Supabase Auth ban update succeeds
create or replace function public.admin_commit_user_status_with_audit(
  p_actor_id uuid,
  p_actor_email text,
  p_target_user_id uuid,
  p_op_token uuid,
  p_action text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.user_profiles%rowtype;
  v_target public.user_profiles%rowtype;
  v_updated public.user_profiles%rowtype;
  v_audit public.admin_audit_logs%rowtype;
  v_next_status text;
  v_audit_action text;
  v_clean_reason text := nullif(left(trim(coalesce(p_reason, '')), 300), '');
begin
  if p_action not in ('disable', 'restore') then
    raise exception 'INVALID_ACTION' using errcode = '22023';
  end if;

  if p_actor_id is null or p_target_user_id is null or p_op_token is null then
    raise exception 'INVALID_PARAMETERS' using errcode = '22023';
  end if;

  if p_actor_id = p_target_user_id then
    return jsonb_build_object('outcome', 'cannot_modify_self');
  end if;

  select *
  into v_actor
  from public.user_profiles
  where id = p_actor_id;

  if not found or v_actor.is_anonymous or v_actor.role <> 'admin' or v_actor.status <> 'active' then
    return jsonb_build_object('outcome', 'forbidden');
  end if;

  select *
  into v_target
  from public.user_profiles
  where id = p_target_user_id
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- Fencing check: ensure this exact operation still owns the active lease
  if v_target.status_lock_token is distinct from p_op_token
     or v_target.status_lock_expires_at is null
     or v_target.status_lock_expires_at <= now() then
    return jsonb_build_object(
      'outcome', 'lease_lost',
      'current_status', v_target.status,
      'status_version', v_target.status_version,
      'auth_sync_status', v_target.auth_sync_status
    );
  end if;

  if v_target.role = 'admin' then
    update public.user_profiles
    set status_lock_token = null,
        status_lock_expires_at = null
    where id = p_target_user_id;
    return jsonb_build_object(
      'outcome', 'cannot_modify_admin',
      'current_status', v_target.status
    );
  end if;

  v_next_status := case when p_action = 'disable' then 'disabled' else 'active' end;
  v_audit_action := case when p_action = 'disable' then 'disable_user' else 'restore_user' end;

  -- Idempotent repeat (also repairs auth_sync_status back to synced after Auth ban matched DB)
  if v_target.status = v_next_status then
    update public.user_profiles
    set auth_sync_status = 'synced',
        status_lock_token = null,
        status_lock_expires_at = null,
        updated_at = now()
    where id = p_target_user_id
    returning * into v_updated;

    return jsonb_build_object(
      'outcome', 'no_change',
      'user', to_jsonb(v_updated),
      'audit', null
    );
  end if;

  update public.user_profiles
  set status = v_next_status,
      status_version = status_version + 1,
      auth_sync_status = 'synced',
      status_lock_token = null,
      status_lock_expires_at = null,
      disabled_at = case when p_action = 'disable' then now() else null end,
      disabled_by = case when p_action = 'disable' then p_actor_id else null end,
      disabled_reason = case when p_action = 'disable' then v_clean_reason else null end,
      updated_at = now()
  where id = p_target_user_id
  returning * into v_updated;

  insert into public.admin_audit_logs (
    actor_id,
    actor_email,
    target_user_id,
    target_email,
    action,
    reason,
    metadata
  )
  values (
    p_actor_id,
    coalesce(nullif(trim(p_actor_email), ''), v_actor.email),
    p_target_user_id,
    v_target.email,
    v_audit_action,
    v_clean_reason,
    jsonb_build_object(
      'previous_status', v_target.status,
      'next_status', v_next_status,
      'status_version', v_updated.status_version,
      'op_token', p_op_token
    )
  )
  returning * into v_audit;

  return jsonb_build_object(
    'outcome', 'updated',
    'user', to_jsonb(v_updated),
    'audit', to_jsonb(v_audit)
  );
end;
$$;

-- Inspect authoritative lease ownership & committed status before any Auth reconcile
create or replace function public.admin_inspect_user_status_lease(
  p_target_user_id uuid,
  p_op_token uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target public.user_profiles%rowtype;
  v_owns boolean := false;
begin
  select *
  into v_target
  from public.user_profiles
  where id = p_target_user_id
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found', 'owns_lease', false);
  end if;

  v_owns := v_target.status_lock_token is not distinct from p_op_token
            and p_op_token is not null
            and v_target.status_lock_expires_at is not null
            and v_target.status_lock_expires_at > now();

  -- If still owning the lease, briefly extend it while Auth reconciliation runs so no other instance preempts mid-reconcile
  if v_owns then
    update public.user_profiles
    set status_lock_expires_at = greatest(status_lock_expires_at, now() + interval '10 seconds')
    where id = p_target_user_id;
  end if;

  return jsonb_build_object(
    'outcome', 'ok',
    'owns_lease', v_owns,
    'current_status', v_target.status,
    'status_version', v_target.status_version,
    'auth_sync_status', v_target.auth_sync_status
  );
end;
$$;

-- Fenced lease release after Auth reconciliation (or failure)
create or replace function public.admin_release_user_status_lease(
  p_target_user_id uuid,
  p_op_token uuid,
  p_auth_synced boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer := 0;
begin
  update public.user_profiles
  set status_lock_token = null,
      status_lock_expires_at = null,
      auth_sync_status = case when p_auth_synced then 'synced' else 'pending' end
  where id = p_target_user_id
    and status_lock_token is not distinct from p_op_token
    and p_op_token is not null;

  get diagnostics v_rows = row_count;
  return jsonb_build_object('released', v_rows > 0);
end;
$$;

revoke all on function public.admin_begin_user_status_op(uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.admin_commit_user_status_with_audit(uuid, text, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.admin_inspect_user_status_lease(uuid, uuid) from public, anon, authenticated;
revoke all on function public.admin_release_user_status_lease(uuid, uuid, boolean) from public, anon, authenticated;

grant execute on function public.admin_begin_user_status_op(uuid, uuid, text, integer) to service_role;
grant execute on function public.admin_commit_user_status_with_audit(uuid, text, uuid, uuid, text, text) to service_role;
grant execute on function public.admin_inspect_user_status_lease(uuid, uuid) to service_role;
grant execute on function public.admin_release_user_status_lease(uuid, uuid, boolean) to service_role;

-- ============================================================================
-- 2. Server-Side Opaque, Session-Bound, Atomically Single-Use Recovery Tokens
-- ============================================================================

create table if not exists public.password_recovery_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id text not null check (length(trim(session_id)) > 0),
  status text not null default 'active' check (status in ('active', 'completing', 'consumed')),
  expires_at timestamptz not null,
  completing_started_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists password_recovery_sessions_user_idx
  on public.password_recovery_sessions (user_id, created_at desc);
create index if not exists password_recovery_sessions_expires_idx
  on public.password_recovery_sessions (expires_at);

alter table public.password_recovery_sessions enable row level security;
revoke all on public.password_recovery_sessions from public, anon, authenticated;
grant all on public.password_recovery_sessions to service_role;

create or replace function public.create_password_recovery_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id text,
  p_ttl_seconds integer default 600
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean_hash text := trim(coalesce(p_token_hash, ''));
  v_clean_sid text := trim(coalesce(p_session_id, ''));
  v_ttl integer := greatest(least(coalesce(p_ttl_seconds, 600), 1800), 30);
  v_row public.password_recovery_sessions%rowtype;
begin
  if length(v_clean_hash) < 32 or p_user_id is null or length(v_clean_sid) = 0 then
    raise exception 'INVALID_RECOVERY_SESSION_PARAMS' using errcode = '22023';
  end if;

  -- Invalidate any earlier unconsumed recovery tokens for this user when a new recovery verification succeeds
  update public.password_recovery_sessions
  set status = 'consumed',
      consumed_at = now()
  where user_id = p_user_id
    and status in ('active', 'completing');

  -- Opportunistic cleanup of old expired rows
  delete from public.password_recovery_sessions
  where expires_at < now() - interval '1 day';

  insert into public.password_recovery_sessions (
    token_hash,
    user_id,
    session_id,
    status,
    expires_at
  )
  values (
    v_clean_hash,
    p_user_id,
    v_clean_sid,
    'active',
    now() + make_interval(secs => v_ttl)
  )
  returning * into v_row;

  return jsonb_build_object(
    'id', v_row.id,
    'expires_at', v_row.expires_at
  );
end;
$$;

create or replace function public.check_password_recovery_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.password_recovery_sessions%rowtype;
begin
  if p_token_hash is null or length(trim(p_token_hash)) < 32 then
    return jsonb_build_object('valid', false, 'reason', 'missing');
  end if;

  select *
  into v_row
  from public.password_recovery_sessions
  where token_hash = trim(p_token_hash);

  if not found then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;

  if v_row.user_id is distinct from p_user_id
     or v_row.session_id is distinct from trim(coalesce(p_session_id, '')) then
    return jsonb_build_object('valid', false, 'reason', 'session_mismatch');
  end if;

  if v_row.status = 'consumed' then
    return jsonb_build_object('valid', false, 'reason', 'consumed');
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;

  if v_row.status = 'completing'
     and v_row.completing_started_at is not null
     and v_row.completing_started_at > now() - interval '30 seconds' then
    return jsonb_build_object('valid', false, 'reason', 'in_progress');
  end if;

  return jsonb_build_object(
    'valid', true,
    'expires_at', v_row.expires_at
  );
end;
$$;

create or replace function public.claim_password_recovery_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.password_recovery_sessions%rowtype;
begin
  if p_token_hash is null or length(trim(p_token_hash)) < 32 then
    return jsonb_build_object('outcome', 'missing');
  end if;

  select *
  into v_row
  from public.password_recovery_sessions
  where token_hash = trim(p_token_hash)
  for update;

  if not found then
    return jsonb_build_object('outcome', 'invalid');
  end if;

  if v_row.user_id is distinct from p_user_id
     or v_row.session_id is distinct from trim(coalesce(p_session_id, '')) then
    return jsonb_build_object('outcome', 'session_mismatch');
  end if;

  if v_row.status = 'consumed' then
    return jsonb_build_object('outcome', 'consumed');
  end if;

  if v_row.expires_at <= now() then
    return jsonb_build_object('outcome', 'expired');
  end if;

  if v_row.status = 'completing'
     and v_row.completing_started_at is not null
     and v_row.completing_started_at > now() - interval '30 seconds' then
    return jsonb_build_object('outcome', 'in_progress');
  end if;

  update public.password_recovery_sessions
  set status = 'completing',
      completing_started_at = now()
  where id = v_row.id
  returning * into v_row;

  return jsonb_build_object(
    'outcome', 'claimed',
    'id', v_row.id,
    'expires_at', v_row.expires_at
  );
end;
$$;

create or replace function public.consume_password_recovery_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer := 0;
begin
  update public.password_recovery_sessions
  set status = 'consumed',
      consumed_at = now()
  where token_hash = trim(coalesce(p_token_hash, ''))
    and user_id = p_user_id
    and session_id = trim(coalesce(p_session_id, ''))
    and status = 'completing';

  get diagnostics v_rows = row_count;
  return jsonb_build_object('consumed', v_rows > 0);
end;
$$;

create or replace function public.release_password_recovery_session(
  p_token_hash text,
  p_user_id uuid,
  p_session_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rows integer := 0;
begin
  update public.password_recovery_sessions
  set status = 'active',
      completing_started_at = null
  where token_hash = trim(coalesce(p_token_hash, ''))
    and user_id = p_user_id
    and session_id = trim(coalesce(p_session_id, ''))
    and status = 'completing';

  get diagnostics v_rows = row_count;
  return jsonb_build_object('released', v_rows > 0);
end;
$$;

revoke all on function public.create_password_recovery_session(text, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.check_password_recovery_session(text, uuid, text) from public, anon, authenticated;
revoke all on function public.claim_password_recovery_session(text, uuid, text) from public, anon, authenticated;
revoke all on function public.consume_password_recovery_session(text, uuid, text) from public, anon, authenticated;
revoke all on function public.release_password_recovery_session(text, uuid, text) from public, anon, authenticated;

grant execute on function public.create_password_recovery_session(text, uuid, text, integer) to service_role;
grant execute on function public.check_password_recovery_session(text, uuid, text) to service_role;
grant execute on function public.claim_password_recovery_session(text, uuid, text) to service_role;
grant execute on function public.consume_password_recovery_session(text, uuid, text) to service_role;
grant execute on function public.release_password_recovery_session(text, uuid, text) to service_role;
