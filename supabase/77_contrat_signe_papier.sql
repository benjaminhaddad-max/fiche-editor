-- « Signé (papier) » se lisait sur la seule présence d'un PDF rangé. Or un
-- contrat créé depuis un modèle range aussi son texte, non signé, dès sa
-- création : « Enregistrer sans envoyer » l'affichait donc signé (Shirel,
-- 09/12/2026, contrat de Théo Monneron), comme les contrats envoyés et pas
-- encore signés. Le dépôt d'un contrat signé est désormais daté à part.
alter table inv_coaching_contracts
  add column if not exists paper_signed_at timestamptz;

-- Reprise : seuls les contrats saisis à la main (sans texte de modèle) ont un
-- PDF qui ne peut venir que d'un dépôt. Les contrats faits depuis un modèle
-- n'ont, à ce jour, que leur texte généré : ils restent non signés.
update inv_coaching_contracts c
set paper_signed_at = coalesce(
  (select max(a.created_at) from inv_audit_log a where a.entity_id = c.id and a.action = 'contrat_document'),
  c.created_at
)
where c.body is null
  and c.document_path is not null
  and c.signed_at is null
  and c.paper_signed_at is null;
