-- Le taux de cotisations salariales des vacataires (en %), réglé dans
-- Espace Social → Paramètres. Vide : le net part tel quel à Net Paye et
-- Silae reconstitue le brut. Réglé : Net Paye reçoit quantité × taux brut,
-- calculés depuis le net de la plateforme pour le redonner au centime
-- (demande de Shirel du 08/12/2026, accord de Ben : « faut que le montant
-- soit le même »).
alter table inv_social_settings
  add column if not exists vacataire_taux_cotisations numeric(7,4)
    check (vacataire_taux_cotisations is null or (vacataire_taux_cotisations >= 0 and vacataire_taux_cotisations < 100));
