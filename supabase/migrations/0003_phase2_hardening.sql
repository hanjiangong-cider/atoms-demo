-- Atoms Demo Phase 2 hardening migration (forward migration 0003):
-- 1. Make public.is_active_account fail-closed (requires an explicit active user_profiles row)
-- 2. Enforce public.is_active_account(v_uid) inside ALL 6 SECURITY DEFINER project write RPCs
-- 3. Add exact-match email lookup RPC (no LIKE/ILIKE wildcards) for guest upgrade conflict checks
-- 4. Add atomic admin status change + audit RPC and atomic admin bootstrap + audit RPC

-- Ensure every existing auth user has a user_profiles row before switching is_active_account to fail-closed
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
on conflict (id) do nothing;

-- 1. Fail-closed active account check: missing profile or non-active status evaluates to false
create or replace function public.is_active_account(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null
    and exists (
      select 1
      from public.user_profiles up
      where up.id = p_uid
        and up.status = 'active'
    );
$$;

revoke all on function public.is_active_account(uuid) from public;
grant execute on function public.is_active_account(uuid) to authenticated, service_role;

-- 2. Enforce active account check across all 6 SECURITY DEFINER project write RPCs

create or replace function public.create_project_with_initial_version(
  p_name text,
  p_initial_files jsonb,
  p_summary text default '初始模板'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean_name text;
  v_project public.projects%rowtype;
  v_version public.versions%rowtype;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  v_clean_name := left(trim(coalesce(p_name, '')), 120);
  if length(v_clean_name) = 0 then
    v_clean_name := '未命名应用';
  end if;

  if p_initial_files is null or jsonb_typeof(p_initial_files) <> 'object' then
    raise exception 'INVALID_INITIAL_FILES' using errcode = '22023';
  end if;

  insert into public.projects (user_id, name)
  values (v_uid, v_clean_name)
  returning * into v_project;

  insert into public.versions (project_id, version_number, files, summary)
  values (v_project.id, 1, p_initial_files, coalesce(nullif(trim(p_summary), ''), '初始模板'))
  returning * into v_version;

  update public.projects
  set current_version_id = v_version.id,
      updated_at = now()
  where id = v_project.id
  returning * into v_project;

  return jsonb_build_object(
    'project', to_jsonb(v_project),
    'version', to_jsonb(v_version)
  );
end;
$$;

create or replace function public.reclaim_stale_project_runs(
  p_project_id uuid,
  p_stale_seconds integer default 135
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer := 0;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  perform 1
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return 0;
  end if;

  update public.runs
  set status = 'interrupted',
      error_code = coalesce(error_code, 'RUN_TIMEOUT_INTERRUPTED'),
      error_message = coalesce(error_message, '任务超过执行时限或连接中断，已保留上一版本，可重新提交。'),
      finished_at = now()
  where project_id = p_project_id
    and status = 'running'
    and started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 135), 30));

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.start_generation_run(
  p_project_id uuid,
  p_request_id text,
  p_base_version_id uuid,
  p_user_content text,
  p_user_parts jsonb default '[]'::jsonb,
  p_daily_limit integer default 20,
  p_stale_seconds integer default 135
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_project public.projects%rowtype;
  v_existing_run public.runs%rowtype;
  v_active_run public.runs%rowtype;
  v_run public.runs%rowtype;
  v_msg public.messages%rowtype;
  v_used_today integer := 0;
  v_today date := (now() at time zone 'UTC')::date;
  v_limit integer := greatest(coalesce(p_daily_limit, 20), 1);
  v_clean_req_id text := trim(coalesce(p_request_id, ''));
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  if length(v_clean_req_id) = 0 or length(v_clean_req_id) > 128 then
    raise exception 'INVALID_REQUEST_ID' using errcode = '22023';
  end if;

  select *
  into v_project
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  update public.runs
  set status = 'interrupted',
      error_code = coalesce(error_code, 'RUN_TIMEOUT_INTERRUPTED'),
      error_message = coalesce(error_message, '任务超过执行时限或连接中断，已保留上一版本，可重新提交。'),
      finished_at = now()
  where project_id = p_project_id
    and status = 'running'
    and started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 135), 30));

  select *
  into v_existing_run
  from public.runs
  where project_id = p_project_id
    and request_id = v_clean_req_id;

  if found then
    return jsonb_build_object(
      'outcome', 'duplicate',
      'run', to_jsonb(v_existing_run),
      'current_version_id', v_project.current_version_id
    );
  end if;

  select *
  into v_active_run
  from public.runs
  where project_id = p_project_id
    and status = 'running'
  limit 1;

  if found then
    return jsonb_build_object(
      'outcome', 'busy',
      'active_run', to_jsonb(v_active_run),
      'current_version_id', v_project.current_version_id
    );
  end if;

  if p_base_version_id is distinct from v_project.current_version_id then
    return jsonb_build_object(
      'outcome', 'version_conflict',
      'current_version_id', v_project.current_version_id
    );
  end if;

  insert into public.daily_generation_usage (user_id, usage_date, count)
  values (v_uid, v_today, 0)
  on conflict (user_id, usage_date) do nothing;

  update public.daily_generation_usage
  set count = count + 1,
      updated_at = now()
  where user_id = v_uid
    and usage_date = v_today
    and count < v_limit
  returning count into v_used_today;

  if not found then
    select count
    into v_used_today
    from public.daily_generation_usage
    where user_id = v_uid
      and usage_date = v_today;

    return jsonb_build_object(
      'outcome', 'quota_exceeded',
      'used_today', coalesce(v_used_today, v_limit),
      'daily_limit', v_limit
    );
  end if;

  insert into public.runs (
    project_id,
    user_id,
    request_id,
    base_version_id,
    status
  )
  values (
    p_project_id,
    v_uid,
    v_clean_req_id,
    v_project.current_version_id,
    'running'
  )
  returning * into v_run;

  insert into public.messages (
    project_id,
    run_id,
    role,
    content,
    parts
  )
  values (
    p_project_id,
    v_run.id,
    'user',
    coalesce(p_user_content, ''),
    case
      when p_user_parts is not null and jsonb_typeof(p_user_parts) = 'array' and jsonb_array_length(p_user_parts) > 0
        then p_user_parts
      else jsonb_build_array(jsonb_build_object('type', 'text', 'text', coalesce(p_user_content, '')))
    end
  )
  returning * into v_msg;

  update public.projects
  set updated_at = now()
  where id = p_project_id;

  return jsonb_build_object(
    'outcome', 'started',
    'run', to_jsonb(v_run),
    'user_message', to_jsonb(v_msg),
    'used_today', v_used_today,
    'daily_limit', v_limit
  );
end;
$$;

create or replace function public.commit_generation_version(
  p_project_id uuid,
  p_run_id uuid,
  p_files jsonb,
  p_summary text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_project public.projects%rowtype;
  v_run public.runs%rowtype;
  v_existing_ver public.versions%rowtype;
  v_new_ver public.versions%rowtype;
  v_next_num integer;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  if p_files is null or jsonb_typeof(p_files) <> 'object' then
    raise exception 'INVALID_FILES' using errcode = '22023';
  end if;

  select *
  into v_project
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  select *
  into v_run
  from public.runs
  where id = p_run_id
    and project_id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'run_not_found');
  end if;

  if v_run.saved_version_id is not null then
    select *
    into v_existing_ver
    from public.versions
    where id = v_run.saved_version_id;

    return jsonb_build_object(
      'outcome', 'already_saved',
      'version', to_jsonb(v_existing_ver)
    );
  end if;

  if v_run.status <> 'running' then
    return jsonb_build_object(
      'outcome', 'run_not_running',
      'status', v_run.status
    );
  end if;

  if v_project.current_version_id is distinct from v_run.base_version_id then
    return jsonb_build_object(
      'outcome', 'version_conflict',
      'current_version_id', v_project.current_version_id
    );
  end if;

  select coalesce(max(version_number), 0) + 1
  into v_next_num
  from public.versions
  where project_id = p_project_id;

  insert into public.versions (
    project_id,
    version_number,
    files,
    summary,
    parent_version_id,
    run_id
  )
  values (
    p_project_id,
    v_next_num,
    p_files,
    left(coalesce(nullif(trim(p_summary), ''), '生成新版本'), 300),
    v_run.base_version_id,
    p_run_id
  )
  returning * into v_new_ver;

  update public.projects
  set current_version_id = v_new_ver.id,
      updated_at = now()
  where id = p_project_id;

  update public.runs
  set saved_version_id = v_new_ver.id
  where id = p_run_id;

  return jsonb_build_object(
    'outcome', 'saved',
    'version', to_jsonb(v_new_ver)
  );
end;
$$;

create or replace function public.finish_generation_run(
  p_project_id uuid,
  p_run_id uuid,
  p_status text,
  p_assistant_content text default '',
  p_assistant_parts jsonb default '[]'::jsonb,
  p_error_code text default null,
  p_error_message text default null,
  p_duration_ms integer default null,
  p_usage jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_run public.runs%rowtype;
  v_msg public.messages%rowtype;
  v_has_msg boolean := false;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  if p_status not in ('completed', 'incomplete', 'failed', 'interrupted') then
    raise exception 'INVALID_STATUS' using errcode = '22023';
  end if;

  perform 1
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  select *
  into v_run
  from public.runs
  where id = p_run_id
    and project_id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'run_not_found');
  end if;

  update public.runs
  set status = p_status,
      error_code = p_error_code,
      error_message = p_error_message,
      duration_ms = p_duration_ms,
      usage = p_usage,
      finished_at = coalesce(finished_at, now())
  where id = p_run_id
  returning * into v_run;

  if length(trim(coalesce(p_assistant_content, ''))) > 0
     or (p_assistant_parts is not null and jsonb_typeof(p_assistant_parts) = 'array' and jsonb_array_length(p_assistant_parts) > 0) then
    insert into public.messages (
      project_id,
      run_id,
      role,
      content,
      parts
    )
    values (
      p_project_id,
      p_run_id,
      'assistant',
      coalesce(p_assistant_content, ''),
      coalesce(p_assistant_parts, '[]'::jsonb)
    )
    returning * into v_msg;
    v_has_msg := true;
  end if;

  update public.projects
  set updated_at = now()
  where id = p_project_id;

  return jsonb_build_object(
    'outcome', 'finished',
    'run', to_jsonb(v_run),
    'assistant_message', case when v_has_msg then to_jsonb(v_msg) else null end
  );
end;
$$;

create or replace function public.restore_project_version(
  p_project_id uuid,
  p_target_version_id uuid,
  p_stale_seconds integer default 135
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_project public.projects%rowtype;
  v_target public.versions%rowtype;
  v_new_ver public.versions%rowtype;
  v_next_num integer;
  v_summary text;
begin
  if v_uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '42501';
  end if;

  if not public.is_active_account(v_uid) then
    raise exception 'ACCOUNT_DISABLED' using errcode = '42501';
  end if;

  select *
  into v_project
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  update public.runs
  set status = 'interrupted',
      error_code = coalesce(error_code, 'RUN_TIMEOUT_INTERRUPTED'),
      error_message = coalesce(error_message, '任务超过执行时限或连接中断，已保留上一版本，可重新提交。'),
      finished_at = now()
  where project_id = p_project_id
    and status = 'running'
    and started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 135), 30));

  if exists (
    select 1
    from public.runs
    where project_id = p_project_id
      and status = 'running'
  ) then
    return jsonb_build_object('outcome', 'busy');
  end if;

  select *
  into v_target
  from public.versions
  where id = p_target_version_id
    and project_id = p_project_id;

  if not found then
    return jsonb_build_object('outcome', 'version_not_found');
  end if;

  select coalesce(max(version_number), 0) + 1
  into v_next_num
  from public.versions
  where project_id = p_project_id;

  v_summary := '恢复到 v' || v_target.version_number ||
    case
      when length(trim(v_target.summary)) > 0 then '（' || left(trim(v_target.summary), 48) || '）'
      else ''
    end;

  insert into public.versions (
    project_id,
    version_number,
    files,
    summary,
    parent_version_id,
    restored_from_version_id
  )
  values (
    p_project_id,
    v_next_num,
    v_target.files,
    v_summary,
    v_project.current_version_id,
    v_target.id
  )
  returning * into v_new_ver;

  update public.projects
  set current_version_id = v_new_ver.id,
      updated_at = now()
  where id = p_project_id
  returning * into v_project;

  insert into public.messages (
    project_id,
    role,
    content,
    parts
  )
  values (
    p_project_id,
    'system',
    '已基于 v' || v_target.version_number || ' 创建新版本 v' || v_new_ver.version_number || '，历史版本已完整保留。',
    jsonb_build_array(
      jsonb_build_object(
        'type', 'text',
        'text', '已基于 v' || v_target.version_number || ' 创建新版本 v' || v_new_ver.version_number || '，历史版本已完整保留。'
      )
    )
  );

  return jsonb_build_object(
    'outcome', 'restored',
    'project', to_jsonb(v_project),
    'version', to_jsonb(v_new_ver)
  );
end;
$$;

revoke all on function public.create_project_with_initial_version(text, jsonb, text) from public;
revoke all on function public.reclaim_stale_project_runs(uuid, integer) from public;
revoke all on function public.start_generation_run(uuid, text, uuid, text, jsonb, integer, integer) from public;
revoke all on function public.commit_generation_version(uuid, uuid, jsonb, text) from public;
revoke all on function public.finish_generation_run(uuid, uuid, text, text, jsonb, text, text, integer, jsonb) from public;
revoke all on function public.restore_project_version(uuid, uuid, integer) from public;

grant execute on function public.create_project_with_initial_version(text, jsonb, text) to authenticated;
grant execute on function public.reclaim_stale_project_runs(uuid, integer) to authenticated;
grant execute on function public.start_generation_run(uuid, text, uuid, text, jsonb, integer, integer) to authenticated;
grant execute on function public.commit_generation_version(uuid, uuid, jsonb, text) to authenticated;
grant execute on function public.finish_generation_run(uuid, uuid, text, text, jsonb, text, text, integer, jsonb) to authenticated;
grant execute on function public.restore_project_version(uuid, uuid, integer) to authenticated;

-- 3. Exact case-insensitive email conflict lookup (no SQL LIKE/ILIKE wildcard matching)
create or replace function public.is_email_registered_by_other(
  p_email text,
  p_current_uid uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
    from auth.users u
    where lower(u.email) = lower(trim(coalesce(p_email, '')))
      and (p_current_uid is null or u.id <> p_current_uid)
  );
$$;

revoke all on function public.is_email_registered_by_other(text, uuid) from public, anon, authenticated;
grant execute on function public.is_email_registered_by_other(text, uuid) to service_role;

-- 4. Atomic admin status update + audit log (single Postgres transaction, row-locked, idempotent)
create or replace function public.admin_set_user_status_with_audit(
  p_actor_id uuid,
  p_actor_email text,
  p_target_user_id uuid,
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

  -- Lock target row to serialize concurrent admin requests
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

  v_next_status := case when p_action = 'disable' then 'disabled' else 'active' end;
  v_audit_action := case when p_action = 'disable' then 'disable_user' else 'restore_user' end;

  -- Idempotent repeat: do not duplicate audit rows if status is already in the requested state
  if v_target.status = v_next_status then
    return jsonb_build_object(
      'outcome', 'no_change',
      'user', to_jsonb(v_target),
      'audit', null
    );
  end if;

  update public.user_profiles
  set status = v_next_status,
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
      'next_status', v_next_status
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

revoke all on function public.admin_set_user_status_with_audit(uuid, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_set_user_status_with_audit(uuid, text, uuid, text, text) to service_role;

-- 5. Atomic admin bootstrap + audit log (exact lowercase email match, single transaction, idempotent)
create or replace function public.admin_bootstrap_with_audit(
  p_target_email text,
  p_reason text default 'Controlled bootstrap via scripts/bootstrap-admin.mjs'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(p_target_email, '')));
  v_target public.user_profiles%rowtype;
  v_updated public.user_profiles%rowtype;
  v_audit public.admin_audit_logs%rowtype;
begin
  if length(v_email) = 0 or position('@' in v_email) = 0 then
    raise exception 'INVALID_EMAIL' using errcode = '22023';
  end if;

  select *
  into v_target
  from public.user_profiles
  where lower(email) = v_email
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  if v_target.is_anonymous or v_target.email_confirmed_at is null then
    return jsonb_build_object('outcome', 'not_verified', 'user', to_jsonb(v_target));
  end if;

  if v_target.status <> 'active' then
    return jsonb_build_object('outcome', 'disabled', 'user', to_jsonb(v_target));
  end if;

  if v_target.role = 'admin' then
    return jsonb_build_object(
      'outcome', 'already_admin',
      'user', to_jsonb(v_target),
      'audit', null
    );
  end if;

  update public.user_profiles
  set role = 'admin',
      updated_at = now()
  where id = v_target.id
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
    v_target.id,
    v_target.email,
    v_target.id,
    v_target.email,
    'bootstrap_admin',
    coalesce(nullif(left(trim(coalesce(p_reason, '')), 300), ''), 'Controlled bootstrap via scripts/bootstrap-admin.mjs'),
    jsonb_build_object('source', 'cli_bootstrap', 'previous_role', v_target.role, 'next_role', 'admin')
  )
  returning * into v_audit;

  return jsonb_build_object(
    'outcome', 'promoted',
    'user', to_jsonb(v_updated),
    'audit', to_jsonb(v_audit)
  );
end;
$$;

revoke all on function public.admin_bootstrap_with_audit(text, text) from public, anon, authenticated;
grant execute on function public.admin_bootstrap_with_audit(text, text) to service_role;
