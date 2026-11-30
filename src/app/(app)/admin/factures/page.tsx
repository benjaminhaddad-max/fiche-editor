import { redirect } from 'next/navigation'

/**
 * Fusionné dans Rémunérations. L'onglet demandé suit : les anciens mails
 * pointent encore ici avec « ?onglet=validees ».
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ onglet?: string }> }) {
  const { onglet } = await searchParams
  const cible = onglet === 'validees' ? 'diverses' : onglet
  redirect(`/remunerations?vue=factures${cible ? `&onglet=${encodeURIComponent(cible)}` : ''}`)
}
