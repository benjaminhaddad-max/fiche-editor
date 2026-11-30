-- 1. La relève de la boîte de dépôt ne se fie plus au drapeau « lu » de Gmail.
-- Un message ouvert à la main dans la boîte (par l'équipe qui vérifie son envoi)
-- était marqué lu, et la relève, qui ne prenait que les non-lus, le sautait pour
-- toujours. On note désormais chaque message traité ; la relève reprend tout ce
-- qui est arrivé ces derniers jours et n'est pas encore noté.
create table if not exists public.inv_depot_messages (
  boite text not null,
  message_key text not null,
  brand text not null,
  traite_at timestamptz not null default now(),
  primary key (boite, message_key)
);
alter table public.inv_depot_messages enable row level security;

-- 2. Une facture d'un expéditeur inconnu dont le fournisseur est membre d'un
-- groupe d'échéancier (ex. les preneurs de notes, sans compte) est reconnue
-- par ce groupe : elle rejoint les factures reçues au lieu d'« À rattacher ».
alter table public.inv_invoices drop constraint if exists inv_invoices_inbound_match_check;
alter table public.inv_invoices add constraint inv_invoices_inbound_match_check
  check (inbound_match is null or inbound_match in ('adresse', 'ia', 'manuel', 'groupe'));
