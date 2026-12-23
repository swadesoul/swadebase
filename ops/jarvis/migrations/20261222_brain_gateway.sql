-- 2026-12-22 Claude: SSS Brain gateway. Everyday (fast-model) chat -> OpenJarvis on Prada; everything else passes through to OpenAI.
begin;
create table if not exists swadebase_ops.brain_gateway_callers (
  name text primary key,
  token_sha256 text not null,          -- SHA-256 of the caller's bearer (its own OpenAI key); the key itself is never stored
  enabled boolean not null default true,
  jarvis_alias text not null default 'jarvis-everyday',
  fallback_model text not null default 'gpt-5.4-mini',
  jarvis_wait_ms int not null default 25000 check (jarvis_wait_ms between 2000 and 90000),
  created_at timestamptz not null default now()
);
create table if not exists swadebase_ops.brain_gateway_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  caller text not null,
  path text not null,
  requested_model text,
  routed_to text not null,             -- 'jarvis:prada' | 'openai' | 'openai-fallback'
  reason text,
  ms int,
  status int
);
create index if not exists brain_gateway_log_at on swadebase_ops.brain_gateway_log (at desc);
alter table swadebase_ops.brain_gateway_callers enable row level security;
alter table swadebase_ops.brain_gateway_log enable row level security;
revoke all on swadebase_ops.brain_gateway_callers, swadebase_ops.brain_gateway_log from anon, authenticated;
insert into swadebase_ops.brain_gateway_callers (name, token_sha256)
  values ('sssbrain', 'ec60e7bc342c3cb83191d76d590d8e2c64b8fd5e976877b4a1811577fab66d7a')
  on conflict (name) do update set token_sha256 = excluded.token_sha256;
commit;
-- 2026-12-22 later: per-caller upstream + Brainiak caller (token stored as SHA-256 only)
alter table swadebase_ops.brain_gateway_callers add column if not exists upstream_base text not null default 'https://api.openai.com/v1' check (upstream_base ~ '^https://');
-- insert brainiak caller: upstream https://swadebase.cloud/adapters/api/llm/v1, fallback MiniMaxAI/MiniMax-M3.1-Flash, jarvis_wait_ms 12000
