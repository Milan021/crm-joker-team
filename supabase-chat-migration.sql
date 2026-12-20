-- supabase-chat-migration.sql
-- Table outlook_tokens — connexion Outlook du chatbot (refresh tokens Microsoft).
-- À exécuter dans Supabase SQL Editor (une seule fois, idempotent).

create table if not exists public.outlook_tokens (
  user_id       uuid primary key references auth.users on delete cascade,
  email         text,                 -- adresse Microsoft connectée
  refresh_token text not null,
  scope         text,
  updated_at    timestamptz not null default now()
);

alter table public.outlook_tokens enable row level security;

-- Chaque utilisateur ne voit/modifie que SON propre token (plus strict que le
-- pattern général du CRM : les refresh tokens sont des secrets).
drop policy if exists outlook_tokens_own on public.outlook_tokens;
create policy outlook_tokens_own on public.outlook_tokens
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

NOTIFY pgrst, 'reload schema';
