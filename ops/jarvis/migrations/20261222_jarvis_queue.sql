-- 2026-12-22 Claude: OpenJarvis job queue. Prada (RTX 5080) pulls first; SWADEBASE fallback takes over when Prada is offline.
begin;
create table if not exists swadebase_ops.jarvis_workers (
  name text primary key check (name ~ '^[a-z0-9-]{3,40}$'),
  token_sha256 text,                      -- only the hash; the token stays on the worker machine
  role text not null check (role in ('primary','fallback')),
  last_heartbeat timestamptz,
  info jsonb not null default '{}'::jsonb,
  enabled boolean not null default true
);
create table if not exists swadebase_ops.jarvis_jobs (
  id uuid primary key default gen_random_uuid(),
  status text not null default 'queued' check (status in ('queued','claimed','done','failed','canceled')),
  prompt text not null check (length(prompt) between 1 and 20000),
  system_prompt text check (system_prompt is null or length(system_prompt) <= 8000),
  agent text not null default 'simple' check (agent in ('simple','orchestrator','react')),
  heavy boolean not null default false,  -- heavy jobs run on Prada only 10 PM-6 AM Central (or on SWADEBASE)
  max_tokens int not null default 800 check (max_tokens between 1 and 4000),
  priority int not null default 5,
  requested_by text not null,
  source text not null default 'mcp',
  worker text references swadebase_ops.jarvis_workers(name),
  model text,
  result text,
  error text,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  meta jsonb not null default '{}'::jsonb
);
create index if not exists jarvis_jobs_queued on swadebase_ops.jarvis_jobs (priority, created_at) where status = 'queued';
create index if not exists jarvis_jobs_requester on swadebase_ops.jarvis_jobs (requested_by, created_at desc);
alter table swadebase_ops.jarvis_workers enable row level security;
alter table swadebase_ops.jarvis_jobs enable row level security;
revoke all on swadebase_ops.jarvis_workers, swadebase_ops.jarvis_jobs from anon, authenticated;
insert into swadebase_ops.jarvis_workers (name, role) values ('prada','primary'), ('swadebase','fallback') on conflict (name) do nothing;
commit;
-- grants applied 2026-12-22: select,insert,update jobs; select,update workers -> swadebase_adapters
-- create policy jarvis_jobs_adapters on swadebase_ops.jarvis_jobs for all to swadebase_adapters using (true) with check (true); create policy jarvis_workers_adapters on swadebase_ops.jarvis_workers for select to swadebase_adapters using (true); create policy jarvis_workers_adapters_upd on swadebase_ops.jarvis_workers for update to swadebase_adapters using (true) with check (true);
