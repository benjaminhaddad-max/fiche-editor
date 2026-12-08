import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth'
import { ligneDuSalarie } from '@/lib/social/donnees'
import { gereLeSocial, lireParametres } from '@/lib/social/parametres'
import { releveDe } from '@/lib/social/releve-donnees'

/**
 * Le relevé mensuel de vacations d'un vacataire, à imprimer et faire
 * signer. Le même que celui qui part joint à l'envoi à Net Paye.
 */
export async function GET(request: Request) {
  const user = await getSessionUser()
  if (!user || !(await gereLeSocial(user))) return NextResponse.json({ error: 'non autorisé' }, { status: 403 })
  const url = new URL(request.url)
  const mois = url.searchParams.get('mois') ?? ''
  const provider = url.searchParams.get('provider') ?? ''
  if (!/^\d{4}-\d{2}$/.test(mois) || !/^[0-9a-f-]{36}$/i.test(provider)) {
    return NextResponse.json({ error: 'paramètres invalides' }, { status: 400 })
  }
  const { tauxCotisationsVacataires: taux } = await lireParametres()
  if (taux == null) return NextResponse.json({ error: 'Taux de cotisations des vacataires non réglé (Espace Social → Paramètres).' }, { status: 409 })
  const l = await ligneDuSalarie(provider, mois)
  if (!l || l.salarie.profil !== 'vacataire') return NextResponse.json({ error: 'vacataire introuvable ce mois-ci' }, { status: 404 })
  const { nom, pdf } = await releveDe(l, mois, taux)
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${nom}"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
