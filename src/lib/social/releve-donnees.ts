import { activeBrand } from '@/lib/brand/actif'
import { releveDuVacataire, type LigneSocial } from './donnees'
import { nomFichierReleve, pdfReleve, type DonneesReleve } from './releve'

const libelleMois = (m: string) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Le relevé PDF d'un vacataire pour le mois, et son nom de fichier. */
export async function releveDe(l: LigneSocial, mois: string, tauxCotisations: number): Promise<{ nom: string; pdf: Buffer; donnees: DonneesReleve }> {
  const { company } = await activeBrand()
  const r = releveDuVacataire(l, tauxCotisations)
  const donnees: DonneesReleve = {
    societe: company,
    mois: libelleMois(mois),
    salarie: { nom: l.salarie.nom, matricule: l.salarie.matricule },
    tauxCotisations,
    lignes: r.lignes,
    brut: r.brut,
    net: r.net,
    paire: r.paire,
    heures: r.heures,
  }
  return { nom: nomFichierReleve(donnees, mois), pdf: await pdfReleve(donnees), donnees }
}
