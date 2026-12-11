/**
 * La saisie mensuelle d'un salarié, ses contrôles et sa traduction en
 * lignes Silae. Rien ici ne touche la base : ce sont des calculs, testés
 * à part (saisie.test.mjs).
 */

import type { CodesSilae } from './parametres'
import type { PaireSilae } from './brut'
import type { EtatDispense } from './dispense'
import { periodesDeLigne, type PeriodeConge } from './jours'
import {
  CHANGEMENT_TRANSPORT_LABEL,
  priseEnChargeTransport,
  VARIABLES,
  type ChangementTransport,
  type LigneHeuresSup,
  type Mutuelle,
  type ProfilSocial,
  type StatutSaisie,
  type VariableSilae,
} from './types'

export interface Salarie {
  providerId: string
  userId: string | null
  nom: string
  email: string | null
  telephone: string | null
  profil: ProfilSocial
  matricule: string | null
  entree: string | null
  sortie: string | null
  /** Profil ou email devinés à l'import, pas encore relus. */
  aVerifier?: boolean
  /** Exclu volontairement de toute demande et relance (voir migration 66). */
  sansRelance?: boolean
  /** Compte partagé voulu : qui remplit pour lui (voir exceptions.ts). */
  declarant?: string | null
  /**
   * Vacataires : taux de cotisations salariales en % (net = brut × (1 − taux)),
   * propre à chacun (cadre ou non-cadre). Vide : le net part tel quel.
   */
  tauxCotisations?: number | null
}

export interface Saisie {
  id: string | null
  period: string
  status: StatutSaisie
  nothing_to_report: boolean
  overtime_hours: number
  overtime_lines: LigneHeuresSup[]
  paid_leave_periods: PeriodeConge[]
  paid_leave_days: number
  paid_leave_start: string | null
  paid_leave_end: string | null
  unpaid_leave_periods: PeriodeConge[]
  unpaid_leave_days: number
  unpaid_leave_start: string | null
  unpaid_leave_end: string | null
  leave_detail: string | null
  sick_leave_periods: PeriodeConge[]
  sick_leave_days: number
  sick_leave_start: string | null
  sick_leave_end: string | null
  sick_leave_detail: string | null
  sick_leave_document: string | null
  /** Un changement d'abonnement est déclaré ce mois-ci. */
  transport: boolean
  transport_changement: ChangementTransport | null
  transport_date: string | null
  /** Montant total réglé par le salarié (pas divisé par 2). */
  transport_amount: number | null
  transport_document: string | null
  transport_renewed: boolean
  /** Abonnement annuel déjà transmis à Net Paye : rien à déclarer, ni montant ni justificatif. */
  transport_annuel: boolean
  mutuelle: Mutuelle
  mutuelle_detail: string | null
  mutuelle_document: string | null
  comment: string | null
  missions_total: number | null
  submitted_at: string | null
  reminded_at: string | null
  validated_at: string | null
  validated_by: string | null
  returned_at: string | null
  return_comment: string | null
  transmitted_at: string | null
}

const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v))
const nn = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
const s = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v))

/** Une ligne de inv_payroll_inputs, lue telle quelle, en saisie typée. */
export function lireSaisie(row: Record<string, unknown> | null | undefined, period: string): Saisie {
  const r = row ?? {}
  const lignes = Array.isArray(r.overtime_lines) ? (r.overtime_lines as LigneHeuresSup[]) : []
  return {
    id: s(r.id),
    period,
    status: ((r.status as StatutSaisie) ?? (r.submitted_at ? 'a_valider' : 'attente')) as StatutSaisie,
    nothing_to_report: Boolean(r.nothing_to_report),
    overtime_hours: n(r.overtime_hours),
    overtime_lines: lignes.map((l) => ({ ...l, heures: n(l.heures) })),
    paid_leave_periods: periodesDeLigne(r.paid_leave_periods, n(r.paid_leave_days), s(r.paid_leave_start), s(r.paid_leave_end)),
    paid_leave_days: n(r.paid_leave_days),
    paid_leave_start: s(r.paid_leave_start),
    paid_leave_end: s(r.paid_leave_end),
    unpaid_leave_periods: periodesDeLigne(r.unpaid_leave_periods, n(r.unpaid_leave_days), s(r.unpaid_leave_start), s(r.unpaid_leave_end)),
    unpaid_leave_days: n(r.unpaid_leave_days),
    unpaid_leave_start: s(r.unpaid_leave_start),
    unpaid_leave_end: s(r.unpaid_leave_end),
    leave_detail: s(r.leave_detail),
    sick_leave_periods: periodesDeLigne(r.sick_leave_periods, n(r.sick_leave_days), s(r.sick_leave_start), s(r.sick_leave_end)),
    sick_leave_days: n(r.sick_leave_days),
    sick_leave_start: s(r.sick_leave_start),
    sick_leave_end: s(r.sick_leave_end),
    sick_leave_detail: s(r.sick_leave_detail),
    sick_leave_document: s(r.sick_leave_document),
    transport: Boolean(r.transport),
    transport_changement: (s(r.transport_changement) as ChangementTransport | null) ?? null,
    transport_date: s(r.transport_date),
    transport_amount: nn(r.transport_amount),
    transport_document: s(r.transport_document),
    transport_renewed: Boolean(r.transport_renewed),
    transport_annuel: Boolean(r.transport_annuel),
    mutuelle: ((r.mutuelle as Mutuelle) ?? 'inconnu') as Mutuelle,
    mutuelle_detail: s(r.mutuelle_detail),
    mutuelle_document: s(r.mutuelle_document),
    comment: s(r.comment),
    missions_total: nn(r.missions_total),
    submitted_at: s(r.submitted_at),
    reminded_at: s(r.reminded_at),
    validated_at: s(r.validated_at),
    validated_by: s(r.validated_by),
    returned_at: s(r.returned_at),
    return_comment: s(r.return_comment),
    transmitted_at: s(r.transmitted_at),
  }
}

/** A répondu : une saisie envoyée, ou « rien à signaler ». Les relances s'arrêtent. */
export const aRepondu = (x: Saisie) => Boolean(x.submitted_at) && x.status !== 'attente'

export interface Anomalie {
  code: string
  texte: string
}

/** Au-delà, un volume d'heures supplémentaires sur un mois est inhabituel. */
export const HEURES_SUP_MAX = 20

/**
 * Les contrôles signalés avant validation (§6). Une saisie sans anomalie
 * peut partir dans la validation en masse ; les autres se regardent une par une.
 */
export function controler(sal: Salarie, x: Saisie, netMissions: number, dispense: EtatDispense = 'aucune'): Anomalie[] {
  const out: Anomalie[] = []
  if (!sal.matricule) out.push({ code: 'matricule', texte: 'Salarié sans matricule Silae' })
  if (!aRepondu(x)) return out
  if (x.transport && !x.transport_document) out.push({ code: 'justif_transport', texte: 'Justificatif de transport manquant' })
  if (x.transport && x.transport_changement !== 'fin_abonnement' && (!x.transport_amount || x.transport_amount <= 0))
    out.push({ code: 'transport_montant', texte: 'Changement de transport sans montant' })
  if (x.transport && !x.transport_date) out.push({ code: 'transport_date', texte: 'Changement de transport sans date' })
  if (x.sick_leave_days > 0 && !x.sick_leave_document) out.push({ code: 'justif_arret', texte: 'Arrêt de travail sans justificatif' })
  // La dispense se signe une fois (dispense.ts) : signée et pas échue, plus
  // d'alerte, ni ce mois-ci ni les suivants. Échue, elle est à refaire.
  if (x.mutuelle === 'dispense' && dispense === 'expiree')
    out.push({ code: 'justif_mutuelle', texte: 'Dispense de mutuelle échue : à faire signer de nouveau' })
  else if (x.mutuelle === 'dispense' && dispense === 'aucune' && !x.mutuelle_document)
    out.push({ code: 'justif_mutuelle', texte: 'Dispense de mutuelle sans justificatif' })
  if (x.overtime_hours > HEURES_SUP_MAX)
    out.push({ code: 'heures_sup', texte: `Volume d’heures sup. inhabituel (${x.overtime_hours} h)` })
  if (x.overtime_lines.some((l) => !l.validees_par))
    out.push({ code: 'valideur', texte: 'Heures sup. sans manager valideur' })
  if (sal.profil === 'vacataire' && netMissions <= 0) out.push({ code: 'sans_mission', texte: 'Vacataire sans mission validée' })
  return out
}

export interface LigneSilae {
  matricule: string
  nom: string
  variable: VariableSilae
  code: string
  valeur: number
  debut: string
  fin: string
}

const fr = (d: string | null | undefined) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '')

function bornesMois(period: string): { debut: string; fin: string } {
  const [y, m] = period.split('-').map(Number)
  const fin = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  return { debut: `${period}-01`, fin }
}

/**
 * Le transport ne part PAS dans le fichier d'import : Nicolas et Odile (Net
 * Paye) le saisissent à la main en attendant le retour de Silae sur le code
 * (Shirel, 24/11/2026). Un récapitulatif joint le remplace
 * (`csvRecapTransport`). Repasser à true quand le code Silae est connu.
 */
export const TRANSPORT_DANS_LE_FICHIER = false

/**
 * Les lignes Silae d'une saisie validée (§7, phase 1 : Matricule / Code /
 * Valeur / Date début / Date fin). Le net des vacataires part en net et
 * Silae reconstitue le brut, sauf quand une paire quantité × taux brut est
 * donnée : elle remplace alors le net. Leurs lignes partent chaque mois,
 * même à 0.
 */
export function lignesSilae(
  sal: Salarie,
  x: Saisie,
  netMissions: number,
  codes: CodesSilae,
  opts: { transport?: boolean; heures?: number; paire?: PaireSilae | null } = {}
): LigneSilae[] {
  const avecTransport = opts.transport ?? TRANSPORT_DANS_LE_FICHIER
  const mois = bornesMois(x.period)
  const out: LigneSilae[] = []
  const pousser = (variable: VariableSilae, valeur: number, debut?: string | null, fin?: string | null, memeAZero = false, decimales = 2) => {
    if (!valeur && !memeAZero) return
    const p = 10 ** decimales
    out.push({
      matricule: sal.matricule ?? '',
      nom: sal.nom,
      variable,
      code: codes[variable] ?? '',
      valeur: Math.round(valeur * p) / p,
      debut: debut || mois.debut,
      fin: fin || debut || mois.fin,
    })
  }
  if (x.nothing_to_report && sal.profil !== 'vacataire') return out
  // Une ligne par période (jours et dates propres à chacune).
  for (const p of x.paid_leave_periods) pousser('conges_payes', p.jours, p.du, p.au)
  for (const p of x.unpaid_leave_periods) pousser('sans_solde', p.jours, p.du, p.au)
  for (const p of x.sick_leave_periods) pousser('arret_maladie', p.jours, p.du, p.au)
  if (x.overtime_lines.length) for (const l of x.overtime_lines) pousser('heures_sup', l.heures, l.du, l.au)
  else pousser('heures_sup', x.overtime_hours)
  if (x.transport && avecTransport) pousser('transport', priseEnChargeTransport(x.transport_amount))
  if (x.mutuelle === 'dispense') pousser('mutuelle_dispense', 1)
  if (x.mutuelle === 'changement') pousser('mutuelle_changement', 1)
  // Un vacataire a ses deux lignes chaque mois, même à 0 : sans ligne,
  // Silae reprend le montant du mois précédent (Odile, Net Paye, 08/12/2026).
  // Avec un taux de cotisations réglé, Net Paye reçoit quantité × taux brut
  // (demande de Shirel, 08/12/2026) ; ils redonnent le net au centime (brut.ts).
  if (sal.profil === 'vacataire') {
    if (opts.paire) {
      pousser('quantite_vacataire', opts.paire.quantite, null, null, true)
      pousser('taux_brut_vacataire', opts.paire.tauxBrut, null, null, true, 4)
    } else {
      pousser('net_vacataire', netMissions, null, null, true)
    }
    pousser('heures_vacataire', opts.heures ?? 0, null, null, true)
  }
  return out
}

/** Les variables utilisées dont le code Silae n'est pas encore renseigné. */
export function codesManquants(lignes: LigneSilae[]): { variable: VariableSilae; libelle: string; lignes: number }[] {
  const compte = new Map<VariableSilae, number>()
  for (const l of lignes) if (!l.code) compte.set(l.variable, (compte.get(l.variable) ?? 0) + 1)
  return [...compte.entries()].map(([variable, lignes]) => ({
    variable,
    libelle: VARIABLES.find((v) => v.cle === variable)?.libelle ?? variable,
    lignes,
  }))
}

/** Le fichier d'import Silae : CSV point-virgule, virgule décimale, dates JJ/MM/AAAA. */
export function csvSilae(lignes: LigneSilae[]): string {
  const champ = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const corps = lignes.map((l) =>
    [l.matricule, l.code, String(l.valeur).replace('.', ','), fr(l.debut), fr(l.fin)].map(champ).join(';')
  )
  return ['Matricule;Code;Valeur;Date début;Date fin', ...corps].join('\r\n') + '\r\n'
}

/**
 * Récapitulatif transport joint à l'envoi Net Paye (Shirel, 11/12/2026) :
 * seulement les salariés qui déclarent un changement ce mois-ci (nouvel
 * abonnement, changement de tarif, fin), avec la date et le montant total
 * réglé. Pas de division par 2 : Net Paye calcule lui-même les 50 %.
 */
export function recapTransport(
  retenues: { salarie: { matricule?: string | null; nom: string }; saisie: Saisie }[]
): { matricule: string; nom: string; changement: string; date: string; montant: number | null }[] {
  return retenues
    .filter((l) => l.saisie.transport && l.saisie.transport_changement)
    .map((l) => ({
      matricule: l.salarie.matricule ?? '',
      nom: l.salarie.nom,
      changement: CHANGEMENT_TRANSPORT_LABEL[l.saisie.transport_changement as ChangementTransport],
      date: l.saisie.transport_date ?? '',
      montant: l.saisie.transport_amount == null ? null : Math.round(l.saisie.transport_amount * 100) / 100,
    }))
}

export function csvRecapTransport(lignes: ReturnType<typeof recapTransport>): string {
  const champ = (v: string) => (/[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const n = (v: number | null) => (v == null ? '' : v.toFixed(2).replace('.', ','))
  const fr = (d: string) => d.split('-').reverse().join('/')
  const corps = lignes.map((l) => [l.matricule, l.nom, l.changement, fr(l.date), n(l.montant)].map(champ).join(';'))
  return ['Matricule;Salarié;Type de changement;Date;Montant total réglé (€)', ...corps].join('\r\n') + '\r\n'
}
