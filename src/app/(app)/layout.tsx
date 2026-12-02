import { AppShell } from '@/components/layout/AppShell'
import { MarqueProvider } from '@/components/brand/MarqueProvider'
import { SelecteurMarque } from '@/components/brand/SelecteurMarque'
import { CouleursMarque } from '@/components/brand/CouleursMarque'
import { BRANDS, estMultiMarque, servedBrandIds } from '@/lib/brand'
import { activeBrand, marquesDisponibles } from '@/lib/brand/actif'
import { FicheAcompleter } from '@/components/profile/FicheAcompleter'
import { ImpersonationBanner } from '@/components/layout/ImpersonationBanner'
import { requireUser } from '@/lib/auth'
import { getImpersonator } from '@/lib/impersonation'
import { createServerSupabase } from '@/lib/supabase/server'
import { countUnread } from '@/lib/threads'
import { isSalaried } from '@/lib/types'
import { gereLeSocial } from '@/lib/social/parametres'
import { maFicheSalarie } from '@/lib/social/salarie'

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const user = await requireUser()

  // Tout ce dont la coque a besoin part en même temps : en série, chaque
  // lecture attendait la précédente et la page payait la somme des trajets.
  const [impersonator, typeEmploi, ficheSalarie, equipe, unread, marque, ecoles] = await Promise.all([
    getImpersonator(user),
    user.role === 'prestataire'
      ? createServerSupabase().then(async (supabase) => {
          const { data } = await supabase.from('inv_providers').select('employment_type').eq('user_id', user.id).maybeSingle()
          return data?.employment_type
        })
      : Promise.resolve(undefined),
    maFicheSalarie(user),
    gereLeSocial(user),
    countUnread(user.id),
    activeBrand(),
    marquesDisponibles(),
  ])

  let salarie = user.role === 'prestataire' && isSalaried(typeEmploi)
  // Espace Social : une fiche salarié ouvre le formulaire mensuel, quel que
  // soit le rôle ; l'équipe paie ouvre la validation.
  const social = { formulaire: Boolean(ficheSalarie), equipe }
  if (user.role === 'prestataire' && social.formulaire) salarie = true
  // Le sélecteur ne s'affiche que s'il y a vraiment un choix à faire :
  // une direction transverse, ou quelqu'un qui travaille pour plusieurs
  // écoles — Meryeme dirige Linova et donne des cours pour Diploma.
  const peutChoisir = ecoles.length > 1

  return (
    <MarqueProvider valeur={marque}>
    <CouleursMarque marque={marque} />
    <AppShell
      selecteurMarque={
        peutChoisir ? (
          <SelecteurMarque marques={ecoles.map((id) => ({ id, nom: BRANDS[id].name }))} active={marque.id} />
        ) : undefined
      }
      user={{ full_name: user.full_name, email: user.email, role: user.role }}
      salarie={salarie}
      social={social}
      unread={unread}
      banner={
        <>
          {impersonator && <ImpersonationBanner admin={impersonator} viewing={user.full_name} />}
          {user.role === 'prestataire' && <FicheAcompleter userId={user.id} />}
        </>
      }
    >
      {children}
    </AppShell>
    </MarqueProvider>
  )
}

/** Le titre de l'onglet suit la marque affichée, pas celle du déploiement. */
export async function generateMetadata() {
  const m = await activeBrand()
  return {
    title: m.appTitle,
    description: m.description,
    icons: { icon: [{ url: m.icon, type: 'image/svg+xml' }] },
  }
}
