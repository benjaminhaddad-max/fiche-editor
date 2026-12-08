-- Le taux de cotisations salariales (net → brut) se règle par vacataire,
-- sur sa fiche (Espace Social → Salariés), et non plus en un taux unique :
-- il peut changer selon le statut, cadre ou non-cadre (Shirel, 08/12/2026).
-- Vide tant que Net Paye ne l'a pas donné : le net de ce vacataire part
-- alors tel quel et Silae reconstitue le brut. L'ancien taux unique
-- (inv_social_settings.vacataire_taux_cotisations, migration 75) n'est plus
-- lu ; la colonne est gardée, vide.
alter table inv_providers
  add column if not exists social_taux_cotisations numeric(7,4)
    check (social_taux_cotisations is null or (social_taux_cotisations >= 0 and social_taux_cotisations < 100));
