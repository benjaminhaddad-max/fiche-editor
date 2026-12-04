import { aVerifier, lignesDeLEcart } from '@/lib/invoice/ecart'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Parmi ces factures, celles qui sont « À vérifier » : écart de montant
 * constaté et pas encore validé par un administrateur. Aucun chemin de
 * paiement (bouton, envoi en comptabilité, relecture Pennylane, tâche
 * planifiée) ne doit toucher à celles-ci.
 */
export async function facturesAVerifier(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const { data } = await createServiceClient()
    .from('inv_invoices')
    .select('id, ai_check, ecart_valide_at')
    .in('id', ids)
  return new Set(
    ((data ?? []) as { id: string; ai_check: never; ecart_valide_at: string | null }[])
      .filter((f) => aVerifier(f))
      .map((f) => f.id)
  )
}

interface LigneOuverte {
  id: string
  total_ht: number
  start_date: string
  detail: string | null
  pricing_type: string
  quantity: number
  unit_amount_ht: number
  statement_id: string | null
  category: { name: string; pennylane_category_id: number | null } | null
}

/**
 * Quand un administrateur valide un écart parce que le prestataire a facturé
 * PLUS que le bordereau, la différence correspond souvent à des prestations
 * validées après l'envoi du bordereau (cas de Salomé Galbois : coaching de
 * fin octobre porté le 02/11, mis sur sa facture d'octobre et payé le 03/11).
 * Laissées ouvertes, elles repartaient sur le bordereau suivant et étaient
 * payées une deuxième fois.
 *
 * On rattache donc à la facture les prestations validées, non facturées,
 * antérieures à la facture, dont la somme fait exactement l'écart. Si aucune
 * combinaison ne tombe juste, on ne touche à rien.
 */
export async function rattacherLignesDeLEcart(invoiceId: string): Promise<string[]> {
  const db = createServiceClient()
  const { data: f } = await db
    .from('inv_invoices')
    .select('id, provider_id, issue_date, statement_id, vat_rate, ai_check')
    .eq('id', invoiceId)
    .maybeSingle()
  const facture = f as unknown as {
    id: string; provider_id: string; issue_date: string; statement_id: string | null; vat_rate: number | null
    ai_check: { read_ht: number | null; expected_ht: number | null } | null
  } | null
  const lu = facture?.ai_check?.read_ht, prevu = facture?.ai_check?.expected_ht
  if (!facture || lu == null || prevu == null) return []
  const ecart = Math.round((Number(lu) - Number(prevu)) * 100) / 100
  if (ecart < 0.01) return []

  const { data: ouvertes } = await db
    .from('inv_missions')
    .select('id, total_ht, start_date, detail, pricing_type, quantity, unit_amount_ht, statement_id, category:inv_categories(name, pennylane_category_id)')
    .eq('provider_id', facture.provider_id)
    .eq('status', 'approved')
    .is('invoice_id', null)
    .lte('start_date', facture.issue_date)
    .order('start_date')
  const choix = lignesDeLEcart((ouvertes ?? []) as unknown as LigneOuverte[], ecart)
  if (!choix) return []

  const ids = choix.map((l) => l.id)
  const anciensBordereaux = [...new Set(choix.map((l) => l.statement_id).filter((s): s is string => !!s && s !== facture.statement_id))]
  await db
    .from('inv_missions')
    .update({ status: 'invoiced', invoice_id: facture.id, statement_id: facture.statement_id })
    .in('id', ids)
    .eq('status', 'approved')
    .is('invoice_id', null)

  const { data: existantes } = await db.from('inv_invoice_lines').select('sort_order').eq('invoice_id', facture.id)
  let ordre = Math.max(0, ...((existantes ?? []) as { sort_order: number }[]).map((l) => Number(l.sort_order)))
  const taux = Number(facture.vat_rate ?? 0)
  await db.from('inv_invoice_lines').insert(
    choix.map((l) => {
      const tva = Math.round(Number(l.total_ht) * taux) / 100
      return {
        invoice_id: facture.id,
        mission_id: l.id,
        description: l.detail ?? 'Prestation',
        category_name: l.category?.name ?? 'Autres',
        pennylane_category_id: l.category?.pennylane_category_id ?? null,
        pricing_type: l.pricing_type,
        quantity: l.quantity,
        unit_amount_ht: l.unit_amount_ht,
        total_ht: l.total_ht,
        vat_rate: taux,
        vat_amount: tva,
        total_ttc: Math.round((Number(l.total_ht) + tva) * 100) / 100,
        period_label: l.start_date.split('-').reverse().join('/'),
        sort_order: ++ordre,
      }
    })
  )

  const { data: toutes } = await db.from('inv_invoice_lines').select('total_ht, vat_amount, total_ttc').eq('invoice_id', facture.id)
  const l = (toutes ?? []) as { total_ht: number; vat_amount: number; total_ttc: number }[]
  const somme = (k: 'total_ht' | 'vat_amount' | 'total_ttc') => Math.round(l.reduce((s, x) => s + Number(x[k]), 0) * 100) / 100
  await db
    .from('inv_invoices')
    .update({ subtotal_ht: somme('total_ht'), vat_amount: somme('vat_amount'), total_ttc: somme('total_ttc') })
    .eq('id', facture.id)

  // Le bordereau qui les portait (pas encore facturé) perd ces lignes : son
  // total est recalculé, comme à la génération.
  for (const b of [...anciensBordereaux, facture.statement_id].filter((s): s is string => !!s)) {
    const { data: rattachees } = await db
      .from('inv_missions')
      .select('total_ht')
      .eq('statement_id', b)
      .in('status', ['approved', 'invoiced'])
    const total = Math.round(((rattachees ?? []) as { total_ht: number }[]).reduce((s, m) => s + Number(m.total_ht), 0) * 100) / 100
    await db.from('inv_statements').update({ total_ht: total }).eq('id', b)
  }
  return ids
}
