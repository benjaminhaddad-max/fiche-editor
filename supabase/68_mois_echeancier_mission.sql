-- Mois d'échéancier choisi à la main sur une prestation (Nolwenn, 30/11/2026).
--
-- À la validation, on voit dans quel bordereau partira la ligne et on peut la
-- reporter (« envoyer à l'échéancier de décembre »). La colonne garde le mois
-- le plus tôt où la ligne peut partir ; vide, c'est la règle ordinaire (mois
-- de la prestation, puis groupe / échéancier tuteurs-coachs). Le bordereau,
-- l'onglet Échéanciers et la page de validation lisent tous cette colonne.
ALTER TABLE inv_missions ADD COLUMN IF NOT EXISTS bordereau_mois text
  CHECK (bordereau_mois IS NULL OR bordereau_mois ~ '^\d{4}-(0[1-9]|1[0-2])$');
