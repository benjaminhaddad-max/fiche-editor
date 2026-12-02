-- 71 — Règles de sécurité (RLS) calculées une fois par requête, plus une fois par ligne.
--
-- Constat (02/12/2026) : lire les 1 146 missions prenait 400 à 500 ms, les
-- lignes de facture 100 à 200 ms. Chaque politique appelait inv_my_role(),
-- inv_me(), inv_my_provider_id() et inv_brand_ok(brand) pour CHAQUE ligne, et
-- chacune de ces fonctions relit inv_users.
--
-- Correctif, sans rien changer à qui voit quoi :
--  1. Les fonctions sans argument sont enveloppées dans (SELECT …) : Postgres
--     les calcule une seule fois pour toute la requête (« initplan »).
--  2. inv_brand_ok devient une fonction SQL simple que Postgres recopie dans
--     la requête ; ce qu'elle lit (marque demandée, marques de la personne)
--     passe par des sous-requêtes calculées, elles aussi, une seule fois.

-- Les écoles des profils actifs de la personne connectée.
create or replace function public.inv_mes_marques()
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(brand), '{}'::text[])
  from inv_users
  where auth_id = auth.uid() and is_active;
$$;

-- Même règle qu'avant, mot pour mot :
--   cible vide ou « all » → visible ;
--   sinon, l'école demandée (en-tête x-marque) est absente ou égale à la
--   cible, ET la personne a un profil actif « all » ou de cette école.
-- Pas de SECURITY DEFINER ni de SET : c'est ce qui permet à Postgres de
-- l'insérer dans la requête au lieu de l'appeler ligne par ligne.
create or replace function public.inv_brand_ok(cible text)
returns boolean
language sql
stable
as $$
  select cible is null
      or cible = 'all'
      or (
        ((select public.inv_marque_demandee()) is null or cible = (select public.inv_marque_demandee()))
        and (
          (select public.inv_mes_marques()) @> array['all']
          or (select public.inv_mes_marques()) @> array[cible]
        )
      );
$$;

-- Toutes les politiques du schéma public : inv_my_role() → (SELECT inv_my_role()), etc.
do $$
declare
  p record;
  motif constant text := '(?<!SELECT )\m(inv_my_role|inv_me|inv_my_provider_id|inv_my_brand)\(\)';
  nouveau_using text;
  nouveau_check text;
  sql text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') ~ motif or coalesce(with_check, '') ~ motif)
  loop
    nouveau_using := regexp_replace(p.qual, motif, '(SELECT \1())', 'g');
    nouveau_check := regexp_replace(p.with_check, motif, '(SELECT \1())', 'g');
    sql := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if p.qual is not null then
      sql := sql || format(' using (%s)', nouveau_using);
    end if;
    if p.with_check is not null then
      sql := sql || format(' with check (%s)', nouveau_check);
    end if;
    execute sql;
  end loop;
end $$;

-- Suite : Postgres refuse de recopier inv_brand_ok dans la requête (ses
-- sous-requêtes la font rappeler à chaque ligne, avec relecture de
-- inv_users). On passe donc les deux valeurs déjà calculées, une fois par
-- requête, à une fonction pure qui ne lit aucune table.
create or replace function public.inv_brand_ok_avec(cible text, demandee text, mes_marques text[])
returns boolean
language sql
immutable
-- Pas de SET search_path : il empêcherait Postgres de l'insérer dans la
-- requête. Elle ne lit aucune table, il n'y a rien à protéger.
as $$
  select cible is null
      or cible = 'all'
      or (
        (demandee is null or cible = demandee)
        and (mes_marques @> array['all'] or mes_marques @> array[cible])
      );
$$;

-- cloison_marque et les autres : inv_brand_ok(x) →
-- inv_brand_ok_avec(x, (SELECT inv_marque_demandee()), (SELECT inv_mes_marques())).
do $$
declare
  p record;
  motif constant text := '\minv_brand_ok\(((?:[^()]|\([^()]*\))*)\)';
  remplacement constant text := 'inv_brand_ok_avec(\1, (SELECT inv_marque_demandee()), (SELECT inv_mes_marques()))';
  sql text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') ~ motif or coalesce(with_check, '') ~ motif)
  loop
    sql := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if p.qual is not null then
      sql := sql || format(' using (%s)', regexp_replace(p.qual, motif, remplacement, 'g'));
    end if;
    if p.with_check is not null then
      sql := sql || format(' with check (%s)', regexp_replace(p.with_check, motif, remplacement, 'g'));
    end if;
    execute sql;
  end loop;
end $$;
