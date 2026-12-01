-- Net convenu d'une note de droits d'auteur, quand il n'est pas celui du
-- précompte du modèle (01/12/2026 : note PDN de Meïmouna Aarab, payée en net
-- après 20 %, règle de Ben pour les gens sous contrat). Vide = le calcul du
-- modèle s'applique, comme avant.
alter table inv_invoices add column if not exists net_convenu numeric(12,2);
comment on column inv_invoices.net_convenu is
  'Net à verser fixé sur la note (remplace le net calculé par le modèle DA). Null : calcul du modèle.';
