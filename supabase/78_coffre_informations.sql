-- Onglet « Informations » (règles droits d'auteur, Nolwenn 11/12/2026) :
-- protégé par un mot de passe dont seul le hash scrypt est gardé ici.
-- RLS sans aucune politique : seule la clé de service (serveur) lit la table.
create table if not exists public.inv_coffre (
  cle text primary key,
  sel text not null,
  hash text not null,
  updated_at timestamptz not null default now()
);
alter table public.inv_coffre enable row level security;
revoke all on public.inv_coffre from anon, authenticated;
