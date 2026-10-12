-- supabase-migration.sql
-- Table hot_signals — veille temps réel Joker Team
-- À exécuter dans Supabase SQL Editor (une seule fois, idempotent).

create table if not exists public.hot_signals (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  published_at timestamptz,
  title        text not null,
  url          text not null unique,          -- clé de déduplication
  source       text,
  score        integer not null default 0 check (score between 0 and 100),
  entreprise   text,
  resume       text,
  angle        text,
  contact_lie  text,
  alerted      boolean not null default false -- true une fois l'alerte email ≥ 70 envoyée
);

create index if not exists hot_signals_created_idx on public.hot_signals (created_at desc);
create index if not exists hot_signals_score_idx   on public.hot_signals (score desc, created_at desc);

-- RLS : Milan seul utilisateur → policies permissives (pattern accepté).
-- À durcir le jour où des membres d'équipe rejoignent le CRM.
alter table public.hot_signals enable row level security;

drop policy if exists hot_signals_anon_all on public.hot_signals;
create policy hot_signals_anon_all on public.hot_signals
  for all to anon using (true) with check (true);

drop policy if exists hot_signals_auth_all on public.hot_signals;
create policy hot_signals_auth_all on public.hot_signals
  for all to authenticated using (true) with check (true);

-- Rafraîchit le cache PostgREST (évite les 400 après ajout de colonnes/table)
NOTIFY pgrst, 'reload schema';
