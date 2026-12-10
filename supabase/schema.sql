-- Run once in the Supabase SQL Editor. Re-running is safe.
begin;
create table if not exists public.financial_plans (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now()
);
create table if not exists public.agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  specialty text not null check (length(trim(specialty)) between 1 and 120),
  instructions text not null check (length(trim(instructions)) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists agents_user_id_idx on public.agents(user_id);
alter table public.financial_plans enable row level security;
alter table public.agents enable row level security;
revoke all on public.financial_plans, public.agents from anon, authenticated;
grant select, insert, update, delete on public.financial_plans, public.agents to authenticated;
drop policy if exists own_plan on public.financial_plans;
create policy own_plan on public.financial_plans for all to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists own_agents on public.agents;
create policy own_agents on public.agents for all to authenticated
using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create table if not exists public.agent_messages (
 id uuid primary key default gen_random_uuid(),
 agent_id uuid not null references public.agents(id) on delete cascade,
 user_id uuid not null references auth.users(id) on delete cascade,
 role text not null check (role in ('user','assistant')),
 content text not null check (length(content) between 1 and 20000),
 created_at timestamptz not null default now()
);
create index if not exists agent_messages_thread on public.agent_messages(agent_id,created_at);
alter table public.agent_messages enable row level security;
revoke all on public.agent_messages from anon, authenticated;
grant select, delete on public.agent_messages to authenticated;
drop policy if exists read_own_messages on public.agent_messages;
create policy read_own_messages on public.agent_messages for select to authenticated using ((select auth.uid())=user_id);
drop policy if exists delete_own_messages on public.agent_messages;
create policy delete_own_messages on public.agent_messages for delete to authenticated using ((select auth.uid())=user_id);
commit;
