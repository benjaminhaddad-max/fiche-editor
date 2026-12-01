import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth'
import { donneesCertificat, renderCertificat } from '@/lib/invoice/certificat-precompte'
import { createServerSupabase } from '@/lib/supabase/server'

/**
 * Certification de précompte d'une note de droits d'auteur payée. Même
 * contrôle d'accès que le PDF de la note : l'auteur ne voit que les siennes,
 * l'admin les voit toutes. Si la somme virée diffère du net certifié, l'auteur
 * n'a rien (la régularisation passe avant) et l'admin voit un projet marqué.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ invoiceId: string }> }
) {
  const { invoiceId } = await params

  const user = await getSessionUser()
  if (!user) {
    return NextResponse.json({ error: 'Non authentifié.' }, { status: 401 })
  }

  const supabase = await createServerSupabase()
  const { data: visible } = await supabase
    .from('inv_invoices')
    .select('id, number')
    .eq('id', invoiceId)
    .maybeSingle()
  if (!visible) {
    return NextResponse.json({ error: 'Note introuvable.' }, { status: 404 })
  }

  try {
    const c = await donneesCertificat(invoiceId)
    if ('refus' in c) {
      return NextResponse.json({ error: c.refus }, { status: 409 })
    }
    const admin = user.role === 'admin'
    if (c.ecart && !admin) {
      return NextResponse.json(
        { error: 'Certification en cours de régularisation : elle sera disponible ici dès que ce sera fait.' },
        { status: 409 }
      )
    }
    const pdf = await renderCertificat(c, admin)
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="Certification-precompte-${visible.number}.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (err) {
    console.error('[certificat precompte]', err)
    return NextResponse.json({ error: 'Génération de la certification impossible.' }, { status: 500 })
  }
}
