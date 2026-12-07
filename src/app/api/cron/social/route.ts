import { NextResponse } from 'next/server'
import { servedBrandIds } from '@/lib/brand'
import { activeBrandId, sousMarque } from '@/lib/brand/actif'
import { deliver } from '@/lib/email/notify'
import { templates } from '@/lib/email/templates'
import { createServiceClient } from '@/lib/supabase/service'
import { etapes, maintenantParis, moisPrecedentDe, repere, type Etape } from '@/lib/social/calendrier'
import { tableauDuMois } from '@/lib/social/donnees'
import { lireParametres } from '@/lib/social/parametres'
import { demanderElements } from '@/lib/social/relances'
import { aRepondu } from '@/lib/social/saisie'
import { GROUPE_LABEL, type GroupeSocial } from '@/lib/social/types'

export const maxDuration = 300

type Db = ReturnType<typeof createServiceClient>

const libelleMois = (m: string) =>
  new Date(`${m}-15T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/**
 * Le calendrier de l'Espace Social, joué chaque heure.
 *
 * Les heures viennent des réglages (Espace Social → Paramètres) : demande
 * le 25 au matin, relance le soir, dernière relance le 26 à midi, clôture
 * le 26 à minuit, pour les fixes comme pour les vacataires (même
 * calendrier). À la clôture, l'équipe paie reçoit l'état du mois.
 *
 * L'envoi à Net Paye n'est pas joué ici : il part sur clic de Shirel,
 * après sa validation (décision par défaut du lot 1).
 *
 * Chaque étape, une fois par mois et par école (inv_cycle_events). Une
 * heure manquée se rattrape dans la journée, jamais le lendemain.
 * Pour essayer : ?date=2026-11-25&heure=8 (avec le secret).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET
  if (secret && request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'non autorisé' }, { status: 401 })
  }
  const url = new URL(request.url)
  const ici = maintenantParis()
  const date = url.searchParams.get('date') ?? ici.date
  const heure = Number(url.searchParams.get('heure') ?? ici.heure)
  const maintenant = repere(date, heure)

  const db = createServiceClient()
  const marques: Record<string, unknown> = {}
  for (const id of servedBrandIds()) {
    marques[id] = await sousMarque(id, () => jouer(db, date, maintenant)).catch((err) => ({
      erreur: err instanceof Error ? err.message : String(err),
    }))
  }
  return NextResponse.json({ ok: true, date, heure, marques })
}

async function jouer(db: Db, date: string, maintenant: string): Promise<Record<string, unknown>> {
  const { calendrier, equipe } = await lireParametres()
  const fait: Record<string, unknown> = {}
  const mois = date.slice(0, 7)

  // Fixes et vacataires : le mois en cours, même calendrier.
  const aJouer: [GroupeSocial, string, Etape][] = (['fixes', 'vacataires'] as GroupeSocial[]).flatMap((g) =>
    etapes(g, mois, calendrier).map((e) => [g, mois, e] as [GroupeSocial, string, Etape])
  )

  for (const [groupe, period, e] of aJouer) {
    if (!e.automatique) continue
    // L'heure est venue, et c'est encore le jour prévu. « Minuit » (24 h)
    // se joue à 0 h le lendemain : la saisie reste ouverte jusque-là.
    const [jour, h] = e.heure >= 24 ? [lendemain(e.date), 0] : [e.date, e.heure]
    if (jour !== date || maintenant < repere(jour, h)) continue
    const cle = `${await activeBrandId()}:social_${groupe}_${e.cle}`
    const { error } = await db.from('inv_cycle_events').insert({ cycle_month: period, event: cle })
    if (error) continue // déjà joué (ou en cours)
    let resultat: unknown
    if (e.cle === 'cloture') resultat = await alerterCloture(groupe, period, equipe)
    else resultat = await demanderElements(groupe, period, e.cle !== 'ouverture')
    await db.from('inv_cycle_events').update({ detail: resultat ?? {} }).eq('cycle_month', period).eq('event', cle)
    fait[`${groupe}:${period}:${e.cle}`] = resultat
  }

  // Validé mais jamais envoyé. L'envoi à Net Paye est un clic de Shirel,
  // groupe par groupe, et rien ne signalait l'oubli : en novembre 2026, seul
  // l'onglet « fixes » est parti. Les vacataires (Sarah Quero, Régis
  // Philippeau…) étaient validés et n'ont pas été payés le 30. Passé
  // l'heure d'envoi, l'équipe paie reçoit un rappel chaque matin tant qu'il
  // reste une saisie validée non transmise, pour ce mois et le précédent.
  const heure = Number(maintenant.slice(11, 13))
  if (heure >= 9) {
    for (const period of [moisPrecedentDe(mois), mois]) {
      for (const groupe of ['fixes', 'vacataires'] as GroupeSocial[]) {
        const envoi = etapes(groupe, period, calendrier).find((e) => e.cle === 'envoi')
        if (!envoi || maintenant < repere(envoi.date, envoi.heure + 2)) continue
        const oublies = (await tableauDuMois(period, groupe)).filter((l) => l.saisie.status === 'valide')
        if (!oublies.length) continue
        const cle = `${await activeBrandId()}:social_${groupe}_non_envoye_${date}`
        const { error } = await db.from('inv_cycle_events').insert({ cycle_month: period, event: cle })
        if (error) continue
        for (const email of equipe) {
          await deliver({
            to: { email },
            ...(await templates()).socialNonEnvoye({
              label: libelleMois(period),
              groupe: GROUPE_LABEL[groupe],
              noms: oublies.map((l) => l.salarie.nom),
              query: `groupe=${groupe}&mois=${period}`,
            }),
            template: 'social_non_envoye',
          })
        }
        fait[`${groupe}:${period}:non_envoye`] = oublies.map((l) => l.salarie.nom)
      }
    }
  }
  return fait
}

function lendemain(d: string): string {
  return new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

/** À la clôture, l'équipe paie reçoit l'état du mois. */
async function alerterCloture(groupe: GroupeSocial, period: string, equipe: string[]) {
  const lignes = await tableauDuMois(period, groupe)
  if (!lignes.length) return { rien: 'aucun salarié' }
  const aValider = lignes.filter((l) => l.saisie.status === 'a_valider')
  const sansReponse = lignes.filter((l) => !aRepondu(l.saisie)).map((l) => l.salarie.nom)
  for (const email of equipe) {
    await deliver({
      to: { email },
      ...(await templates()).socialCloture({
        label: libelleMois(period),
        groupe: GROUPE_LABEL[groupe],
        aValider: aValider.length,
        sansReponse,
        anomalies: aValider.filter((l) => l.anomalies.length).length,
      }),
      template: 'social_cloture',
    })
  }
  return { aValider: aValider.length, sansReponse: sansReponse.length, prevenus: equipe.length }
}
