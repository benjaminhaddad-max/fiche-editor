import { activeBrandId } from '@/lib/brand/actif'
import { estAcquise, lignesPaie, type LignePaie } from '@/lib/paie'
import { createServiceClient } from '@/lib/supabase/service'
import { etatDispense, type Dispense, type EtatDispense } from './dispense'
import { comptePartage } from './exceptions'
import { maintenantParis } from './calendrier'
import { controler, lignesSilae, lireSaisie, type Anomalie, type LigneSilae, type Salarie, type Saisie } from './saisie'
import type { CodesSilae } from './parametres'
import { lignesReleve, paireSilae, type MissionBrut, type PaireSilae } from './brut'
import { groupeDuProfil, type GroupeSocial, type ProfilSocial } from './types'

export const COLONNES_FICHE =
  'id, user_id, legal_name, phone, employment_type, silae_matricule, social_profile, social_entry_date, social_exit_date, social_a_verifier, social_sans_relance, social_taux_cotisations, user:inv_users!inv_providers_user_id_fkey(full_name, email, phone, is_active)'

interface FicheBrute {
  id: string
  user_id: string | null
  legal_name: string
  phone: string | null
  silae_matricule: string | null
  social_profile: ProfilSocial | null
  social_entry_date: string | null
  social_exit_date: string | null
  social_a_verifier?: boolean
  social_sans_relance?: boolean
  social_taux_cotisations?: number | string | null
  user: { full_name: string; email: string; phone: string | null; is_active: boolean } | null
}

export function salarieDeLaFiche(f: FicheBrute): Salarie {
  // Compte partagé voulu (matricule 00048) : le salarié garde son nom, le
  // titulaire du compte est seulement « celui qui remplit ».
  const partage = comptePartage(f.silae_matricule)
  return {
    providerId: f.id,
    userId: f.user_id,
    nom: partage ? f.legal_name : (f.user?.full_name ?? f.legal_name),
    declarant: partage ? partage.declarant : null,
    sansRelance: !!f.social_sans_relance,
    email: f.user?.email ?? null,
    // Le SMS part au numéro de la fiche, sinon à celui du compte.
    telephone: f.phone || f.user?.phone || null,
    profil: f.social_profile ?? 'fixe',
    matricule: f.silae_matricule,
    entree: f.social_entry_date,
    sortie: f.social_exit_date,
    aVerifier: !!f.social_a_verifier && !partage,
    tauxCotisations: f.social_taux_cotisations == null ? null : Number(f.social_taux_cotisations),
  }
}

/** Tous les salariés de l'école (fiches rattachées à l'Espace Social). */
export async function salaries(): Promise<Salarie[]> {
  const { data } = await createServiceClient()
    .from('inv_providers')
    .select(COLONNES_FICHE)
    .eq('brand', await activeBrandId())
    .not('social_profile', 'is', null)
  return ((data ?? []) as unknown as FicheBrute[])
    .filter((f) => !f.user || f.user.is_active)
    .map(salarieDeLaFiche)
    .sort((a, b) => a.nom.localeCompare(b.nom, 'fr'))
}

/**
 * Présent ce mois-ci : entré avant la fin du mois, pas sorti avant son
 * début. Une sortie dans le mois est encore sollicitée (solde de tout
 * compte), plus le mois suivant.
 */
export function presentLeMois(s: Salarie, period: string): boolean {
  const debut = `${period}-01`
  const [y, m] = period.split('-').map(Number)
  const fin = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  if (s.entree && s.entree > fin) return false
  if (s.sortie && s.sortie < debut) return false
  return true
}

export interface LigneSocial {
  salarie: Salarie
  groupe: GroupeSocial
  saisie: Saisie
  /** Net des missions validées par les managers (vacataires). */
  netMissions: number
  /** Le net des missions acquises à l'instant, avant tout figeage. */
  netEnCours: number
  missions: LignePaie[]
  /** Missions déclarées qu'aucun manager n'a encore validées. */
  missionsEnAttente: number
  anomalies: Anomalie[]
  /** La dernière dispense de mutuelle signée, et où elle en est aujourd'hui. */
  dispense: Dispense | null
  etatDispense: EtatDispense
}

/** La dernière dispense signée de chaque fiche (la plus récente fait foi). */
export async function dernieresDispenses(ids?: string[]): Promise<Map<string, Dispense>> {
  let q = createServiceClient()
    .from('inv_mutuelle_dispenses')
    .select('id, provider_id, situation, organisme, echeance, signe_le, signature, document')
    .order('signed_at', { ascending: false })
  if (ids) q = q.in('provider_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000'])
  const { data } = await q
  const out = new Map<string, Dispense>()
  for (const d of (data ?? []) as (Dispense & { provider_id: string })[]) if (!out.has(d.provider_id)) out.set(d.provider_id, d)
  return out
}

/** Missions d'un mois pour les vacataires, par fiche. */
async function missionsParFiche(period: string): Promise<Map<string, LignePaie[]>> {
  const [y, m] = period.split('-').map(Number)
  const fin = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  const lignes = await lignesPaie(`${period}-01`, fin)
  const out = new Map<string, LignePaie[]>()
  for (const l of lignes) out.set(l.providerId, [...(out.get(l.providerId) ?? []), l])
  return out
}

/** Le tableau du mois : chaque salarié présent, sa saisie, ses contrôles. */
export async function tableauDuMois(period: string, groupe?: GroupeSocial): Promise<LigneSocial[]> {
  const db = createServiceClient()
  const [tous, { data: saisies }, missions, dispenses] = await Promise.all([
    salaries(),
    db.from('inv_payroll_inputs').select('*').eq('period', period),
    missionsParFiche(period),
    dernieresDispenses(),
  ])
  const aujourdhui = maintenantParis().date
  const parFiche = new Map((saisies ?? []).map((x) => [x.provider_id as string, x as Record<string, unknown>]))
  return tous
    .filter((s) => presentLeMois(s, period))
    .filter((s) => !groupe || groupeDuProfil(s.profil) === groupe)
    .map((s) => {
      const saisie = lireSaisie(parFiche.get(s.providerId), period)
      const ms = s.profil === 'vacataire' ? (missions.get(s.providerId) ?? []) : []
      const acquises = ms.filter((l) => estAcquise(l.status))
      const live = Math.round(acquises.reduce((t, l) => t + l.total, 0) * 100) / 100
      // Une fois validé, le net est figé : c'est lui qui part dans le fichier.
      const netMissions = saisie.missions_total ?? live
      const dispense = dispenses.get(s.providerId) ?? null
      const etat = etatDispense(dispense, aujourdhui)
      return {
        salarie: s,
        groupe: groupeDuProfil(s.profil),
        saisie,
        netMissions,
        netEnCours: live,
        missions: ms,
        missionsEnAttente: ms.length - acquises.length,
        anomalies: controler(s, saisie, netMissions, etat),
        dispense,
        etatDispense: etat,
      }
    })
}

export async function ligneDuSalarie(providerId: string, period: string): Promise<LigneSocial | null> {
  const lignes = await tableauDuMois(period)
  return lignes.find((l) => l.salarie.providerId === providerId) ?? null
}

/** Les heures des missions acquises d'un vacataire, et ses forfaits sans horaire. */
export function heuresDuMois(l: Pick<LigneSocial, 'missions'>): { heures: number; sansHoraire: number } {
  const acquises = l.missions.filter((m) => estAcquise(m.status))
  const heures = acquises.reduce((t, m) => t + (m.heures ?? 0), 0)
  return { heures: Math.round(heures * 100) / 100, sansHoraire: acquises.filter((m) => m.heures == null).length }
}

/**
 * Ce qui part dans le fichier Silae d'un groupe.
 *
 * Les saisies validées, et pour les vacataires une ligne à 0 pour chacun de
 * ceux qui n'ont rien ce mois-ci : sans ligne, Silae reprend le montant du
 * mois précédent (Odile, Net Paye, 08/12/2026). C'est ainsi qu'en novembre
 * 2026 les bulletins de vacataires ont repris le fichier d'octobre.
 *
 * Un vacataire qui a des missions validées mais dont la saisie ne l'est
 * pas bloque l'envoi : le laisser dehors, c'est lui faire reprendre son
 * mois précédent ; l'envoyer à 0, c'est ne pas le payer.
 */
/** Les missions acquises d'un vacataire, sous la forme qu'attend le calcul du brut. */
export function missionsBrut(l: Pick<LigneSocial, 'missions'>): MissionBrut[] {
  return l.missions
    .filter((m) => estAcquise(m.status))
    .map((m) => ({ date: m.date, detail: m.detail, quantity: m.quantity, total: m.total, heures: m.heures }))
}

/**
 * Le net part tel quel chez Net Paye, sans conversion en brut (Shirel,
 * 11/12/2026 : « laisser vides les taux net → brut »). Net Paye
 * reconstitue le brut dans Silae. Repasser à true pour revenir au calcul
 * quantité × taux brut depuis le taux de cotisations de chaque fiche.
 */
export const BRUT_DEPUIS_NET = false

/**
 * La paire quantité × taux brut d'un vacataire, ou null tant que son taux
 * de cotisations (réglé sur sa fiche, un par vacataire) est vide.
 */
export function paireDuVacataire(l: LigneSocial, net = l.netMissions): PaireSilae | null {
  const tauxCotisations = l.salarie.tauxCotisations ?? null
  if (!BRUT_DEPUIS_NET || tauxCotisations == null || l.salarie.profil !== 'vacataire') return null
  return paireSilae(net > 0 ? missionsBrut(l) : [], Math.max(net, 0), tauxCotisations)
}

/** Le relevé mensuel d'un vacataire : chaque mission, son taux brut, son brut, son net. */
export function releveDuVacataire(l: LigneSocial, tauxCotisations: number) {
  const missions = missionsBrut(l)
  const { lignes, brut } = lignesReleve(missions, l.netMissions, tauxCotisations)
  return { lignes, brut, net: l.netMissions, paire: paireSilae(missions, l.netMissions, tauxCotisations), heures: heuresDuMois(l) }
}

export function contenuFichier(tableau: LigneSocial[], codes: CodesSilae): {
  retenues: LigneSocial[]
  aZero: LigneSocial[]
  aValider: LigneSocial[]
  lignes: LigneSilae[]
} {
  const retenues = tableau.filter((l) => l.saisie.status === 'valide')
  const vacatairesHors = tableau.filter(
    (l) => l.salarie.profil === 'vacataire' && l.saisie.status !== 'valide' && l.saisie.status !== 'transmis'
  )
  const aZero = vacatairesHors.filter((l) => l.netEnCours <= 0)
  const aValider = vacatairesHors.filter((l) => l.netEnCours > 0)
  const lignes = [
    ...retenues.flatMap((l) =>
      lignesSilae(l.salarie, l.saisie, l.netMissions, codes, { heures: heuresDuMois(l).heures, paire: paireDuVacataire(l) })
    ),
    ...aZero.flatMap((l) =>
      lignesSilae(l.salarie, { ...l.saisie, nothing_to_report: true }, 0, codes, { heures: 0, paire: paireDuVacataire(l, 0) })
    ),
  ]
  return { retenues, aZero, aValider, lignes }
}

export interface DetailVacataire {
  presentiel: number
  distanciel: number
  /** Heures dont la mission ne dit pas présentiel ou distanciel (hybride compris). */
  nonPrecise: number
  /** Les forfaits sans horaire, hors heures. */
  forfaits: number
  /** Les taux horaires nets (après abattement) du mois, ex. « 9,60 €/h ». */
  tauxHoraires: string[]
}

const euros = (v: number) => v.toFixed(2).replace('.', ',')

/** Heures présentiel / distanciel et taux horaires nets des missions acquises d'un vacataire. */
export function detailVacataire(l: Pick<LigneSocial, 'missions'>): DetailVacataire {
  const acquises = l.missions.filter((m) => estAcquise(m.status))
  const somme = (f: (m: LignePaie) => boolean) =>
    Math.round(acquises.filter((m) => m.heures != null && f(m)).reduce((t, m) => t + (m.heures ?? 0), 0) * 100) / 100
  const taux = new Set<number>()
  for (const m of acquises) {
    if (m.tarification !== 'forfait_horaire') continue
    taux.add(Math.round(m.unit * (1 - m.abattement / 100) * 100) / 100)
  }
  return {
    presentiel: somme((m) => m.modalite === 'presentiel'),
    distanciel: somme((m) => m.modalite === 'distanciel'),
    nonPrecise: somme((m) => m.modalite !== 'presentiel' && m.modalite !== 'distanciel'),
    forfaits: acquises.filter((m) => m.heures == null).length,
    tauxHoraires: [...taux].sort((a, b) => a - b).map((t) => `${euros(t)} €/h`),
  }
}

/** Le nombre d'étudiants accompagnés de chaque fiche sous contrat de coaching actif. */
export async function etudiantsCoaching(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const { data } = await createServiceClient()
    .from('inv_coaching_contracts')
    .select('provider_id, headcount, status, contract_type')
    .in('provider_id', ids)
    .eq('status', 'active')
    .eq('contract_type', 'coaching')
  for (const c of (data ?? []) as { provider_id: string; headcount: number | null; contract_type: string | null }[]) {
    if (c.headcount == null) continue
    out.set(c.provider_id, (out.get(c.provider_id) ?? 0) + Number(c.headcount))
  }
  return out
}

/** Le « taux du contrat » lisible : taux horaires nets, étudiants accompagnés, forfaits. */
export function tauxDuContrat(d: DetailVacataire, etudiants: number | undefined): string {
  const morceaux = [...d.tauxHoraires]
  if (etudiants != null) morceaux.push(`coaching : ${etudiants} étudiant(s) accompagné(s)`)
  if (d.forfaits) morceaux.push(`${d.forfaits} forfait(s) sans horaire`)
  return morceaux.join(' ; ')
}
