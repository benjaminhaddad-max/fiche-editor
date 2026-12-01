import { redirect } from 'next/navigation'
import { FlecheMois } from '@/components/ui/FlecheMois'
import { PageHeader } from '@/components/ui/Page'
import type { TabItem } from '@/components/ui/Tabs'
import { VueMois } from '@/components/remunerations/VueMois'
import { VueFactures } from '@/components/remunerations/VueFactures'
import { VueDepenses } from '@/components/remunerations/VueDepenses'
import { VuePaie } from '@/components/remunerations/VuePaie'
import { MiscInvoiceUpload } from '@/components/admin/MiscInvoiceUpload'
import { ModelesFactures } from '@/components/remunerations/ModelesFactures'
import { Card } from '@/components/ui/Page'
import { requireRole } from '@/lib/auth'
import { nombreSansDeclaration } from '@/lib/manquants'
import { activeCycle, cycleForMonth, nextCycle, previousCycle } from '@/lib/cycle'
import { createServiceClient } from '@/lib/supabase/service'
import { activeBrand, activeBrandScope } from '@/lib/brand/actif'
import { ongletsDuMois } from '@/components/layout/onglets-du-mois'

export const maxDuration = 300

/**
 * Tout l'argent au même endroit : factures, éléments de paie, bulletins,
 * envoi au social. Un seul onglet dans le menu, des sous-onglets à
 * l'intérieur — c'est le même sujet vu sous plusieurs angles.
 */
export default async function RemunerationsPage({
  searchParams,
}: {
  searchParams: Promise<{ vue?: string; mois?: string; onglet?: string; etape?: string }>
}) {
  const user = await requireRole('manager', 'admin')
  const { vue, mois, onglet, etape } = await searchParams
  // La paie des salariés vit désormais dans l'Espace Social.
  if (vue === 'paie' && user.role === 'admin') redirect('/social')
  const cycle = mois && /^\d{4}-\d{2}$/.test(mois) ? cycleForMonth(mois) : activeCycle()

  // Les mêmes onglets que « Prestations » : c'est le même mois, vu plus
  // loin dans son parcours. Les avoir en double dans le menu obligeait à
  // ressortir pour suivre un montant de bout en bout.
  const marque = await activeBrand()
  const vues: TabItem[] = ongletsDuMois(
    user.role,
    0,
    await nombreSansDeclaration(user.role === 'manager' ? { managerId: user.id } : {}),
    cycle.month,
    marque.comptabilite
  )
  if (user.role !== 'admin') {
    vues.push({ key: 'deposer', label: 'Déposer une facture', href: '/remunerations?vue=deposer' })
  }

  const connues = new Set(vues.map((v) => v.key))
  const courant = vue && connues.has(vue) ? vue : user.role === 'admin' ? 'mois' : 'paie'
  const { data: cats } =
    courant === 'deposer'
      ? await createServiceClient()
          .from('inv_categories')
          .select('id, name')
          .in('brand', (await activeBrandScope()))
          .eq('is_active', true)
          .order('sort_order')
      : { data: [] }

  return (
    <>
      <PageHeader
        title="Rémunérations"
        description="Ce que vous versez chaque mois : factures des indépendants, éléments variables des salariés, bulletins."
        tabs={vues}
        currentTab={courant}
      />

      {courant !== 'deposer' && (
        <div className="mb-5 flex flex-wrap items-center gap-3 text-sm">
          <FlecheMois href={`/remunerations?vue=${courant}&mois=${previousCycle(cycle).month}`} sens="prec" />
          <p className="font-semibold capitalize text-navy">{cycle.label}</p>
          <FlecheMois href={`/remunerations?vue=${courant}&mois=${nextCycle(cycle).month}`} sens="suiv" />
        </div>
      )}

      {courant === 'mois' && <VueMois cycle={cycle} />}
      {courant === 'factures' && (
        <>
          <ModelesFactures />
          <VueFactures onglet={onglet} />
        </>
      )}
      {courant === 'paie' && <VuePaie cycle={cycle} etape={etape} role={user.role} userId={user.id} />}
      {courant === 'depenses' && marque.comptabilite && <VueDepenses cycle={cycle} />}
      {courant === 'deposer' && <ModelesFactures />}
      {courant === 'deposer' && (
        <Card className="p-5">
          <MiscInvoiceUpload categories={cats ?? []} inboundAddress={marque.inboundEmail} />
        </Card>
      )}
    </>
  )
}
