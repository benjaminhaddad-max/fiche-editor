import type { ReviewMission } from '@/components/validation/ValidationTable'
import type { MissionStatus } from '@/lib/types'
import { createServerSupabase } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { getContractContext } from '@/lib/contract-context'
import { activeBrandId } from '@/lib/brand/actif'
import { activeCycle, todayParis } from '@/lib/cycle'
import { moisDeVersementSuivants, moisEcheancierLigne, type QuiEcheancier } from '@/lib/echeancier'
import { estAuteur, isSalaried, type Employment } from '@/lib/types'

export const MISSION_WITH_RELATIONS = `
  id, provider_id, bordereau_mois, detail, formation, regularisation, regul_period, manager_id, start_date, end_date, pricing_type, quantity, unit_amount_ht,
  start_time, end_time, groupe, subject, modality, location,
  total_ht, abatement_rate, status, submitted_at, manager_approved_at, admin_approved_at,
  rejected_at, rejection_reason,
  category:inv_categories(name, provider_label),
  provider:inv_providers(legal_name, employment_type, pay_abatement, vat_regime),
  manager:inv_users!inv_missions_manager_id_fkey(full_name),
  valideur:inv_users!inv_missions_manager_approved_by_fkey(full_name)
`

interface RawMission {
  id: string
  provider_id: string
  bordereau_mois: string | null
  detail: string
  formation: string | null
  regularisation: boolean
  regul_period: string | null
  manager_id: string | null
  abatement_rate: number
  start_date: string
  end_date: string | null
  start_time: string | null
  end_time: string | null
  groupe: string | null
  subject: string | null
  modality: string | null
  location: string | null
  pricing_type: ReviewMission['pricing_type']
  quantity: number
  unit_amount_ht: number
  total_ht: number
  manager_approved_at: string | null
  category: { name: string; provider_label: string | null } | null
  provider: {
    legal_name: string
    employment_type: string
    pay_abatement: number
    vat_regime: string
  } | null
  manager: { full_name: string } | null
  valideur: { full_name: string } | null
}

export function toReviewMission(row: RawMission): ReviewMission {
  return {
    id: row.id,
    provider_id: row.provider_id,
    bordereau_mois: row.bordereau_mois,
    detail: row.detail,
    formation: row.formation,
    regularisation: row.regularisation,
    regul_period: row.regul_period,
    manager_id: row.manager_id,
    abatement_rate: Number(row.abatement_rate ?? 0),
    start_date: row.start_date,
    end_date: row.end_date,
    start_time: row.start_time,
    end_time: row.end_time,
    groupe: row.groupe,
    subject: row.subject,
    modality: row.modality,
    location: row.location,
    pricing_type: row.pricing_type,
    quantity: Number(row.quantity),
    unit_amount_ht: Number(row.unit_amount_ht),
    total_ht: Number(row.total_ht),
    category_name: row.category?.name ?? '—',
    provider_name: row.provider?.legal_name ?? '—',
    // On ne propose de lever un abattement que si sa fiche en prévoit un.
    abattable: Number(row.provider?.pay_abatement ?? 0) > 0,
    salarie: isSalaried(row.provider?.employment_type as Employment | undefined),
    auteur: estAuteur(row.provider?.employment_type as Employment | undefined),
    // Une retenue n'a pas la même raison selon qui la subit : les charges
    // du contrat pour un salarié, la TVA pour qui passe par un portage.
    motifAbattement: row.provider?.vat_regime === 'normal' ? ('TVA' as const) : ('contrat' as const),
    manager_name: row.manager?.full_name ?? '—',
    // Qui a validé, et quand. Sans ça, l'administration ne distinguait pas
    // une ligne déjà vue par son manager d'une ligne encore à voir : le
    // tableau affichait le manager rattaché, pas celui qui avait tranché.
    manager_approved_at: row.manager_approved_at,
    valide_par: row.valideur?.full_name ?? null,
  }
}

/**
 * Les prestations de SES prestataires qui ont atterri chez quelqu'un d'autre.
 *
 * Un prestataire se trompe de destinataire en déclarant, et la ligne part
 * dans la liste d'un collègue : celui à qui elle revient ne la voit nulle
 * part, et ne peut donc pas la réclamer. Eloïse l'a demandé — « quand on
 * voit qu'une mission a été donnée au mauvais manager, qu'on puisse la
 * récupérer ».
 *
 * « Ses » prestataires, ce sont ceux dont il est le manager par défaut :
 * c'est la seule marque, dans les données, de qui encadre qui. On ne montre
 * donc rien d'autre — un manager ne fouille pas les lignes de ses collègues.
 *
 * La lecture passe par le client de service : les règles de la base ne
 * laissent un manager voir que ce qui lui est confié, et c'est bien ce
 * qu'on veut par défaut.
 */
export async function getMissionsEgarees(managerId: string): Promise<ReviewMission[]> {
  const db = createServiceClient()
  const brand = await activeBrandId()

  const { data: fiches } = await db
    .from('inv_providers')
    .select('id')
    .eq('brand', brand)
    .eq('default_manager_id', managerId)
  const siennes = (fiches ?? []).map((f) => f.id)
  if (!siennes.length) return []

  const { data, error } = await db
    .from('inv_missions')
    .select(MISSION_WITH_RELATIONS)
    .eq('brand', brand)
    .in('provider_id', siennes)
    .neq('manager_id', managerId)
    .in('status', ['submitted', 'manager_approved'])
    // Facturée ou partie en paie, une ligne ne change plus de main.
    .is('invoice_id', null)
    .is('payroll_batch_id', null)
    .order('start_date', { ascending: true })
  if (error) {
    console.error('[getMissionsEgarees]', error.message)
    return []
  }

  const rows = await avecEcheancier((data as unknown as RawMission[]).map(toReviewMission))
  const contexte = await getContractContext(rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, contract: contexte.get(r.id) }))
}

/** Prestations dans un etat donne, avec toutes les relations d'affichage. */
export async function getMissionsByStatus(
  statuses: MissionStatus[],
  opts: { managerId?: string } = {}
): Promise<ReviewMission[]> {
  const supabase = await createServerSupabase()
  let query = supabase
    .from('inv_missions')
    .select(MISSION_WITH_RELATIONS)
    .eq('brand', (await activeBrandId()))
    .in('status', statuses)
    .order('start_date', { ascending: true })

  if (opts.managerId) query = query.eq('manager_id', opts.managerId)

  const { data, error } = await query
  if (error) {
    console.error('[getMissionsByStatus]', error.message)
    return []
  }

  const rows = await avecEcheancier((data as unknown as RawMission[]).map(toReviewMission))
  const contexte = await getContractContext(rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, contract: contexte.get(r.id) }))
}

/**
 * Le mois d'échéancier de chaque ligne, et les mois où on peut la reporter
 * (Nolwenn, 30/11/2026). Même calcul que l'envoi des bordereaux et l'onglet
 * Échéanciers : groupe de la fiche, règle tuteurs/coachs, choix fait à la main.
 *
 * Les fiches se lisent par le client de service : les groupes d'échéancier
 * ne sont pas ouverts aux managers par les règles de la base, et sans eux le
 * mois affiché serait faux.
 */
async function avecEcheancier(rows: ReviewMission[]): Promise<ReviewMission[]> {
  const ids = [...new Set(rows.map((r) => r.provider_id).filter(Boolean))] as string[]
  if (!ids.length) return rows
  const db = createServiceClient()
  const brand = await activeBrandId()
  const { data } = await db
    .from('inv_providers')
    .select('id, intervenant_type, tags, groupe:inv_echeancier_groupes(mois_sans_versement)')
    .in('id', ids)
  const fiches = new Map(((data ?? []) as unknown as ({ id: string } & Exclude<QuiEcheancier, readonly string[] | null | undefined>)[]).map((f) => [f.id, f]))
  const enCours = activeCycle(todayParis()).month
  return rows.map((r) => {
    const qui = (r.provider_id && fiches.get(r.provider_id)) || null
    const prevu = moisEcheancierLigne({ start_date: r.start_date }, qui, brand, enCours)
    return {
      ...r,
      echeancier: moisEcheancierLigne(r, qui, brand, enCours),
      echeancier_prevu: prevu,
      echeancier_choix: moisDeVersementSuivants(prevu, qui, brand),
    }
  })
}
