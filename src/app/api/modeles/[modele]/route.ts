import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth'
import { activeBrandId } from '@/lib/brand/actif'
import { MODELES, renderModele, type ModeleFacture } from '@/lib/invoice/modeles'

/** Télécharge un modèle de facture vierge (voir `MODELES`). */
export async function GET(_request: Request, { params }: { params: Promise<{ modele: string }> }) {
  const user = await getSessionUser()
  if (user?.role !== 'admin' && user?.role !== 'manager')
    return NextResponse.json({ error: 'non autorisé' }, { status: 403 })
  const { modele } = await params
  if (!(modele in MODELES)) return NextResponse.json({ error: 'modèle inconnu' }, { status: 404 })
  const m = modele as ModeleFacture
  const pdf = await renderModele(m, await activeBrandId())
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${MODELES[m].fichier}"`,
      'Cache-Control': 'private, max-age=300',
    },
  })
}
