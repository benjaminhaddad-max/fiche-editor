-- Transport : le salarié ne déclare plus son abonnement chaque mois, seulement
-- un changement (Shirel, 11/12/2026) : nouvel abonnement, changement de tarif
-- ou fin d'abonnement, avec sa date et le montant total qu'il a réglé.
-- Net Paye calcule lui-même la prise en charge à 50 %.
alter table public.inv_payroll_inputs
  add column if not exists transport_changement text
    check (transport_changement in ('nouvel_abonnement', 'changement_tarif', 'fin_abonnement')),
  add column if not exists transport_date date;
