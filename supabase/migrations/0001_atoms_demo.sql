-- Atoms Demo initial database schema, RLS policies, and transactional RPC functions.
-- Target: Supabase Postgres with Anonymous Auth enabled.

create extension if not exists pgcrypto;

-- 1. Core Tables
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) > 0 and length(name) <= 120),
  current_version_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  version_number integer not null check (version_number >= 1),
  files jsonb not null,
  summary text not null default '',
  parent_version_id uuid references public.versions(id) on delete set null,
  restored_from_version_id uuid references public.versions(id) on delete set null,
  run_id uuid,
  created_at timestamptz not null default now(),
  unique (project_id, version_number)
);

create table if not exists public.runs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id text not null check (length(trim(request_id)) > 0 and length(request_id) <= 128),
  base_version_id uuid references public.versions(id) on delete set null,
  status text not null check (status in ('running', 'completed', 'incomplete', 'failed', 'interrupted')),
  saved_version_id uuid references public.versions(id) on delete set null,
  error_code text,
  error_message text,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  usage jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  unique (project_id, request_id)
);

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  run_id uuid references public.runs(id) on delete set null,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null default '',
  parts jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.daily_generation_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null,
  count integer not null default 0 check (count >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, usage_date)
);

-- Foreign keys that form cycles between projects <-> versions <-> runs
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'projects_current_version_id_fkey'
  ) then
    alter table public.projects
      add constraint projects_current_version_id_fkey
      foreign key (current_version_id) references public.versions(id) on delete set null;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'versions_run_id_fkey'
  ) then
    alter table public.versions
      add constraint versions_run_id_fkey
      foreign key (run_id) references public.runs(id) on delete set null;
  end if;
end $$;

-- 2. Indexes (including single active run per project guarantee)
create index if not exists projects_user_updated_idx on public.projects (user_id, updated_at desc);
create index if not exists versions_project_num_idx on public.versions (project_id, version_number desc);
create index if not exists messages_project_created_idx on public.messages (project_id, created_at asc);
create index if not exists runs_project_created_idx on public.runs (project_id, created_at desc);
create unique index if not exists runs_one_active_per_project_idx
  on public.runs (project_id)
  where status = 'running';

-- 3. Row Level Security & Least Privilege
-- Clients can only read their own rows via RLS; all writes go through validated transactional RPCs.
alter table public.projects enable row level security;
alter table public.versions enable row level security;
alter table public.runs enable row level security;
alter table public.messages enable row level security;
alter table public.daily_generation_usage enable row level security;

revoke all on public.projects from anon, authenticated;
revoke all on public.versions from anon, authenticated;
revoke all on public.runs from anon, authenticated;
revoke all on public.messages from anon, authenticated;
revoke all on public.daily_generation_usage from anon, authenticated;

grant select on public.projects to authenticated;
grant select on public.versions to authenticated;
grant select on public.runs to authenticated;
grant select on public.messages to authenticated;
grant select on public.daily_generation_usage to authenticated;

drop policy if exists projects_select_own on public.projects;
create policy projects_select_own
  on public.projects
  for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists versions_select_own on public.versions;
create policy versions_select_own
  on public.versions
  for select
  to authenticated
  using (
    exists (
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
    exists (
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
  using (user_id = auth.uid());

-- 4. Transactional RPC Functions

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

  if length(v_clean_req_id) = 0 or length(v_clean_req_id) > 128 then
    raise exception 'INVALID_REQUEST_ID' using errcode = '22023';
  end if;

  -- Lock project row to serialize ownership check, concurrency, restore, and commit
  select *
  into v_project
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- Reclaim stale runs that exceeded timeout
  update public.runs
  set status = 'interrupted',
      error_code = coalesce(error_code, 'RUN_TIMEOUT_INTERRUPTED'),
      error_message = coalesce(error_message, '任务超过执行时限或连接中断，已保留上一版本，可重新提交。'),
      finished_at = now()
  where project_id = p_project_id
    and status = 'running'
    and started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 135), 30));

  -- 1. Idempotency check by (project_id, request_id)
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

  -- 2. Single running task per project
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

  -- 3. Optimistic base version check
  if p_base_version_id is distinct from v_project.current_version_id then
    return jsonb_build_object(
      'outcome', 'version_conflict',
      'current_version_id', v_project.current_version_id
    );
  end if;

  -- 4. Atomic daily quota check (max 20 generations per visitor per day)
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

  -- 5. Create run and persist user message atomically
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

  -- At most one version saved per run: repeat call returns the same committed version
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

  select *
  into v_project
  from public.projects
  where id = p_project_id
    and user_id = v_uid
  for update;

  if not found then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  -- Reclaim stale runs first
  update public.runs
  set status = 'interrupted',
      error_code = coalesce(error_code, 'RUN_TIMEOUT_INTERRUPTED'),
      error_message = coalesce(error_message, '任务超过执行时限或连接中断，已保留上一版本，可重新提交。'),
      finished_at = now()
  where project_id = p_project_id
    and status = 'running'
    and started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 135), 30));

  -- Prevent restore while a generation run is active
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

-- Restrict execute permissions explicitly to authenticated users only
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
