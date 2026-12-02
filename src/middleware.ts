import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * Rafraichit la session Supabase et bloque l'acces anonyme.
 * Le controle fin des roles se fait dans les pages (requireRole).
 */
export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // getClaims vérifie la signature du jeton sur place (clés ES256 du projet,
  // mises en cache) au lieu d'interroger le serveur d'authentification à
  // chaque clic. Il rafraîchit la session si elle a expiré, comme avant.
  const { data } = await supabase.auth.getClaims()
  const user = data?.claims?.sub ? { id: data.claims.sub } : null

  const { pathname } = request.nextUrl

  // La page d'invitation doit rester accessible sans session : c'est
  // justement là qu'on en ouvre une.
  if (pathname === '/bienvenue') return supabaseResponse
  if (pathname === '/api/invitation') return supabaseResponse
  // Le cron s'authentifie par son propre secret, pas par une session.
  if (pathname.startsWith('/api/cron/')) return supabaseResponse
  // Dépôt venu de HubDiploma : même chose, son secret à lui.
  if (pathname === '/api/commissions/depot') return supabaseResponse
  // Signature d'un contrat : la personne arrive par son lien, sans compte.
  if (pathname.startsWith('/signature/') || pathname.startsWith('/api/signature/')) return supabaseResponse

  if (pathname === '/login') {
    if (user) {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url)
    }
    return supabaseResponse
  }

  if (!user) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icons/|logo).*)'],
}
