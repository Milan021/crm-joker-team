-- supabase-rls-migration.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Verrouillage RLS du CRM Joker Team.
--
-- AVANT : toutes les tables sont lisibles/modifiables avec la seule clé anon
--         (publique, embarquée dans le JavaScript du site) — vérifié le
--         01/12/2026 : les 13 tables répondaient 200 sans authentification.
--
-- APRÈS : seuls les utilisateurs connectés (rôle "authenticated") accèdent
--         aux données. Le frontend envoie automatiquement le JWT de session.
--         Les crons Vercel utilisent SUPABASE_SERVICE_ROLE_KEY qui contourne
--         la RLS par conception : ils continuent de fonctionner sans changement.
--
-- À exécuter dans Supabase SQL Editor (une seule fois, idempotent).
-- ─────────────────────────────────────────────────────────────────────────────

do $$
declare
  t text;
  pol record;
  tables text[] := array[
    'contacts', 'opportunites', 'candidats', 'interactions', 'audits',
    'generated_mails', 'prospect_scores', 'smart_alerts', 'veille_config',
    'veille_items', 'facturations_mensuelles', 'contact_followups', 'hot_signals'
  ];
begin
  foreach t in array tables loop
    -- 1. Supprime toutes les policies existantes (ex. accès public "anon using (true)")
    for pol in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t
    loop
      execute format('drop policy %I on public.%I', pol.policyname, t);
    end loop;

    -- 2. Active la RLS et n'autorise que les utilisateurs authentifiés
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (true) with check (true)',
      t || '_authenticated_all', t
    );
  end loop;
end $$;

-- Rafraîchit le cache PostgREST
NOTIFY pgrst, 'reload schema';

-- Vérification : doit renvoyer 13 lignes avec rowsecurity = true
select tablename, rowsecurity
from pg_tables
where schemaname = 'public'
  and tablename = any (array[
    'contacts', 'opportunites', 'candidats', 'interactions', 'audits',
    'generated_mails', 'prospect_scores', 'smart_alerts', 'veille_config',
    'veille_items', 'facturations_mensuelles', 'contact_followups', 'hot_signals'
  ])
order by tablename;

-- ─────────────────────────────────────────────────────────────────────────────
-- RETOUR ARRIÈRE (en cas de problème, à exécuter tel quel) :
--
-- do $$
-- declare t text;
-- begin
--   foreach t in array array[
--     'contacts','opportunites','candidats','interactions','audits',
--     'generated_mails','prospect_scores','smart_alerts','veille_config',
--     'veille_items','facturations_mensuelles','contact_followups','hot_signals'
--   ] loop
--     execute format('alter table public.%I disable row level security', t);
--   end loop;
-- end $$;
-- notify pgrst, 'reload schema';
-- ─────────────────────────────────────────────────────────────────────────────
