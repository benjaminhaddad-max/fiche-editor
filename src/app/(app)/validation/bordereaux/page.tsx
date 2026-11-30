import { Suspense } from 'react'
import { Send } from 'lucide-react'
import { FlecheMois } from '@/components/ui/FlecheMois'
import { CalendrierMois } from '@/components/cycle/CalendrierMois'
import { LigneBordereau, type LigneDetail } from '@/components/bordereaux/LigneBordereau'
import { Card, EmptyState, StatTile } from '@/components/ui/Page'
import { PrestationsNav } from '@/components/prestations/PrestationsNav'
import { RecherchePrestataire } from '@/components/prestations/RecherchePrestataire'
import { correspondPrestataire } from '@/lib/recherche-prestataire'
import { SubmitButton } from '@/components/ui/SubmitButton'
import { requireRole } from '@/lib/auth'
import { activeCycle, cycleForMonth, nextCycle, previousCycle, todayParis } from '@/lib/cycle'
import { formatDateLong, money, round2 } from '@/lib/format'
import { createServiceClient } from '@/lib/supabase/service'
import type { AiCheck, Employment, InvoiceStatus } from '@/lib/types'
import { envoyerMaintenant, relancer } from './actions'
import { porterEcheance } from '@/app/(app)/missions/actions'
import { echeancesProposees } from '@/lib/echeances'
import { activeBrandId } from '@/lib/brand/actif'
import { estAuteur, isSalaried } from '@/lib/types'
import { moisDeVersement, moisEcheancierLigne, versementCeMois } from '@/lib/echeancier'
import { INTERVENANTS, INTERVENANT_LABEL, INTERVENANT_PLURIEL, SANS_TYPE, estIntervenant, type Intervenant } from '@/lib/intervenant'

interface Ligne {
  id: string
  provider_id: string
  manager_id: string
  detail: string
  start_date: string
  total_ht: number
  status: string
  statement_id: string | null
  bordereau_mois: string | null
  provider: { legal_name: string; employment_type: Employment; tags: string[] | null; intervenant_type: string | null; groupe: { mois_sans_versement: number[] } | null } | null
  category: { name: string } | null
  manager: { full_name: string } | null
}

export default async function BordereauxPage({
  searchParams,
}: {
  searchParams: Promise<{ mois?: string; q?: string; type?: string; onglet?: string }>
}) {
  const user = await requireRole('manager', 'admin')
  const { mois, q, type: filtreType, onglet: ongletDemande } = await searchParams
  const cherche = (q ?? '').trim()
  // La recherche suit le changement de mois : on cherche une personne, pas un mois.
  const suffixe = cherche ? `&q=${encodeURIComponent(cherche)}` : ''
  const today = todayParis()
  const cycle = mois && /^\d{4}-\d{2}$/.test(mois) ? cycleForMonth(mois) : activeCycle(today)
  const envoye = today >= cycle.statementDate
  const db = createServiceClient()
  const ecole = await activeBrandId()

  // Lignes du mois, tous statuts utiles : c'est la matière du bordereau.
  const { data: lData } = await db
    .from('inv_missions')
    .select(
      `id, provider_id, manager_id, detail, start_date, total_ht, status, statement_id, bordereau_mois,
       provider:inv_providers(legal_name, employment_type, tags, intervenant_type, groupe:inv_echeancier_groupes(mois_sans_versement)),
       category:inv_categories(name),
       manager:inv_users!inv_missions_manager_id_fkey(full_name)`
    )
    .eq('brand', ecole)
    .gte('start_date', cycle.periodStart)
    .lte('start_date', cycle.periodEnd)
    .in('status', ['submitted', 'manager_approved', 'approved', 'invoiced'])
    .order('start_date')
  const lignesDuMois = (lData ?? []) as unknown as Ligne[]

  // Ce qui est déclaré ou validé sur des mois précédents mais pas encore
  // rattaché à un bordereau : c'est l'échéancier qui dit quand ça se règle,
  // pas la date de validation.
  const debutRecul = cycleForMonth(
    (() => {
      const [a, m] = cycle.month.split('-').map(Number)
      const d = new Date(Date.UTC(a, m - 1 - 6, 1))
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
    })()
  ).periodStart
  const { data: lPrec } = await db
    .from('inv_missions')
    .select(
      `id, provider_id, manager_id, detail, start_date, total_ht, status, statement_id, bordereau_mois,
       provider:inv_providers(legal_name, employment_type, tags, intervenant_type, groupe:inv_echeancier_groupes(mois_sans_versement)),
       category:inv_categories(name),
       manager:inv_users!inv_missions_manager_id_fkey(full_name)`
    )
    .eq('brand', ecole)
    .gte('start_date', debutRecul)
    .lt('start_date', cycle.periodStart)
    .is('statement_id', null)
    .in('status', ['submitted', 'manager_approved', 'approved'])
    .order('start_date')
  const lignesAnterieures = (lPrec ?? []) as unknown as Ligne[]

  // Mois de règlement de chaque ligne = celui de l'échéancier de la personne
  // (groupe, ou tuteurs/coachs Medibox), à partir du mois de la mission — ou
  // du mois choisi à la main à la validation (« envoyer à décembre »).
  const suivMois = nextCycle(cycle).month
  // Une ligne en retard (mission d'un mois déjà envoyé) part au plus tôt dans
  // ce bordereau, puis suit l'échéancier : un coach Medibox qui déclare en
  // novembre un cours d'octobre est payé en décembre, pas affiché « à payer
  // ce mois-ci » (Kaoutar, signalée par Nolwenn le 30/11). Même calcul que
  // la page de validation et l'envoi des bordereaux.
  const reglement = (l: Ligne) => moisEcheancierLigne(l, l.provider, ecole, cycle.month)
  const lignes: Ligne[] = []
  const lignesSuivant: Ligne[] = []
  const lignesFutures: Ligne[] = []
  // Missions d'un intervenant dont le paiement est étalé : elles ne partent pas
  // dans ce bordereau, leurs parts mensuelles y entrent à la place.
  const { data: plansActifs } = await db
    .from('inv_lissages')
    .select('provider_id, mois_debut_source, mois_fin_source')
    .eq('brand', ecole)
    .eq('actif', true)
  const etalee = (l: Ligne) =>
    l.status !== 'invoiced' &&
    (plansActifs ?? []).some(
      (p) =>
        p.provider_id === l.provider_id &&
        l.start_date.slice(0, 7) >= p.mois_debut_source &&
        l.start_date.slice(0, 7) <= p.mois_fin_source
    )
  for (const l of [...lignesAnterieures, ...lignesDuMois]) {
    if (etalee(l)) continue
    const r = reglement(l)
    if (r <= cycle.month) lignes.push(l)
    else if (r === suivMois) lignesSuivant.push(l)
    else lignesFutures.push(l)
  }

  const { data: sData } = await db
    .from('inv_statements')
    .select(
      `id, provider_id, total_ht, status, reminder_count, reminded_at,
       invoice:inv_invoices!inv_statements_invoice_id_fkey(id, number, status, ai_check)`
    )
    .eq('cycle_month', cycle.month)
  const { data: hData } = await db
    .from('inv_statements')
    .select(
      `id, provider_id, cycle_month, total_ht, status, sent_at,
       provider:inv_providers!inner(legal_name, brand),
       invoice:inv_invoices!inv_statements_invoice_id_fkey(number, status)`
    )
    .eq('provider.brand', ecole)
    .lt('cycle_month', cycle.month)
    .order('cycle_month', { ascending: false })
    .limit(300)
  const historique = ((hData ?? []) as unknown as {
    id: string
    cycle_month: string
    total_ht: number
    status: string
    provider: { legal_name: string } | null
    invoice: { number: string; status: InvoiceStatus } | null
  }[]).filter((h) => correspondPrestataire(h.provider?.legal_name ?? '', cherche))
  const bordereaux = new Map(
    ((sData ?? []) as unknown as {
      id: string
      provider_id: string
      total_ht: number
      status: string
      reminder_count: number
      invoice: { id: string; number: string; status: InvoiceStatus; ai_check: AiCheck | null } | null
    }[]).map((s) => [s.provider_id, s])
  )

  // Un manager ne suit que les prestataires pour qui il a des lignes.
  const parPresta = new Map<
    string,
    {
      nom: string
      salarie: boolean
      /** Prof, tuteur, coach… ; null si la fiche n'est pas classée. */
      type: Intervenant | null
      total: number
      auteur: boolean
      /** Tuteur ou coach sans versement ce mois-ci : payé avec le mois suivant. */
      reporte: boolean
      /** Bordereau qui reprendra ses lignes quand il n'y a pas de versement ce mois-ci. */
      versement: ReturnType<typeof cycleForMonth> | null
      sienne: number
      enAttente: number
      lignes: LigneDetail[]
    }
  >()
  for (const l of lignes) {
    const c = parPresta.get(l.provider_id) ?? {
      nom: l.provider?.legal_name ?? '—',
      salarie: isSalaried(l.provider?.employment_type),
      type: estIntervenant(l.provider?.intervenant_type) ? l.provider.intervenant_type : null,
      auteur: estAuteur(l.provider?.employment_type),
      reporte: !versementCeMois(cycle.month, l.provider, ecole),
      versement: versementCeMois(cycle.month, l.provider, ecole)
        ? null
        : cycleForMonth(moisDeVersement(cycle.month, l.provider, ecole)),
      total: 0,
      sienne: 0,
      enAttente: 0,
      lignes: [],
    }
    if (['approved', 'invoiced', 'manager_approved'].includes(l.status)) c.total += Number(l.total_ht)
    if (l.manager_id === user.id) c.sienne += Number(l.total_ht)
    if (l.status === 'submitted') c.enAttente++
    // Un manager relit son mois : il voit tout le bordereau de la personne,
    // et sait lesquelles sont les siennes.
    c.lignes.push({
      id: l.id,
      detail: l.detail,
      date: l.start_date,
      categorie: l.category?.name ?? '—',
      manager: l.manager?.full_name ?? '—',
      sienne: l.manager_id === user.id,
      montant: Number(l.total_ht),
      status: l.status,
    })
    parPresta.set(l.provider_id, c)
  }
  const visibles = [...parPresta.entries()]
    .filter(([, v]) => user.role === 'admin' || v.sienne > 0)
    .sort((a, b) => a[1].nom.localeCompare(b[1].nom, 'fr'))

  const recus = visibles.filter(([id]) => {
    const s = bordereaux.get(id)?.invoice?.status
    return s && s !== 'issued'
  }).length
  const independants = visibles.filter(([, v]) => !v.salarie && !v.reporte)
  const reportes = visibles.filter(([, v]) => v.reporte)
  const enAttente = visibles.reduce((n, [, v]) => n + v.enAttente, 0)

  // Les tuiles gardent le mois entier ; seule la liste suit la recherche.
  // Même règle que l'écran de validation : « HT » ne veut rien dire pour
  // qui n'émet pas de facture.
  const uniteBordereau =
    visibles.length === 0 || visibles.every(([, v]) => !v.salarie && !v.auteur)
      ? 'HT'
      : visibles.every(([, v]) => v.salarie)
        ? 'net à payer'
        : visibles.every(([, v]) => v.auteur)
          ? 'brut'
          : ''
  // Combien de personnes par groupe : c'est ce que Nolwenn coche à l'envoi.
  const parGroupe = new Map<string, number>()
  for (const [, v] of visibles) parGroupe.set(v.type ?? SANS_TYPE, (parGroupe.get(v.type ?? SANS_TYPE) ?? 0) + 1)
  const groupeFiltre = filtreType && (estIntervenant(filtreType) || filtreType === SANS_TYPE) ? filtreType : null
  const affiches = visibles.filter(
    ([, v]) => correspondPrestataire(v.nom, cherche) && (!groupeFiltre || (v.type ?? SANS_TYPE) === groupeFiltre)
  )

  // Ce que les contrats prévoient et que personne n'a porté sur le mois :
  // une échéance oubliée, c'est quelqu'un qui n'est pas payé.
  const aPorter = await echeancesProposees(today, {
    managerId: user.role === 'manager' ? user.id : undefined,
  })

  const prec = previousCycle(cycle)
  const suiv = nextCycle(cycle)

  // Onglets : ce qui se règle ce mois-ci, ce qui est programmé le mois
  // suivant, plus tard, et ce qui a déjà été réglé.
  const onglet: 'payer' | 'suivant' | 'futurs' | 'historique' =
    ongletDemande === 'suivant' || ongletDemande === 'futurs' || ongletDemande === 'historique'
      ? ongletDemande
      : 'payer'
  const ailleurs = (liste: Ligne[]) => {
    const m = new Map<
      string,
      { nom: string; salarie: boolean; type: Intervenant | null; total: number; sienne: number; enAttente: number; versement: string; lignes: LigneDetail[] }
    >()
    for (const l of liste) {
      const c = m.get(l.provider_id) ?? {
        nom: l.provider?.legal_name ?? '—',
        salarie: isSalaried(l.provider?.employment_type),
        type: estIntervenant(l.provider?.intervenant_type) ? l.provider.intervenant_type : null,
        total: 0,
        sienne: 0,
        enAttente: 0,
        versement: cycleForMonth(reglement(l)).label,
        lignes: [],
      }
      if (['approved', 'invoiced', 'manager_approved'].includes(l.status)) c.total += Number(l.total_ht)
      if (l.manager_id === user.id) c.sienne += Number(l.total_ht)
      if (l.status === 'submitted') c.enAttente++
      c.lignes.push({
        id: l.id,
        detail: l.detail,
        date: l.start_date,
        categorie: l.category?.name ?? '—',
        manager: l.manager?.full_name ?? '—',
        sienne: l.manager_id === user.id,
        montant: Number(l.total_ht),
        status: l.status,
      })
      m.set(l.provider_id, c)
    }
    return [...m.entries()]
      .filter(([, v]) => (user.role === 'admin' || v.sienne > 0) && correspondPrestataire(v.nom, cherche))
      .sort((a, b) => a[1].nom.localeCompare(b[1].nom, 'fr'))
  }
  const entreesSuivant = ailleurs(lignesSuivant)
  const entreesFutures = ailleurs(lignesFutures)
  const somme = (e: ReturnType<typeof ailleurs>) => round2(e.reduce((n, [, v]) => n + v.total, 0))
  const surOnglet = `&onglet=`

  return (
    <>
      <PrestationsNav
        user={user}
        current="bordereaux"
        description="Le bordereau global part le 1er : toutes les missions de chaque prestataire, tous pôles réunis."
      />
      <CalendrierMois pour="manager" />

      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 text-sm">
          <FlecheMois href={`/validation/bordereaux?mois=${prec.month}${suffixe}`} sens="prec" />
          <p className="font-semibold capitalize text-navy">{cycle.label}</p>
          <FlecheMois href={`/validation/bordereaux?mois=${suiv.month}${suffixe}`} sens="suiv" />
          <span className="text-muted">
            {envoye
              ? `bordereaux envoyés le ${formatDateLong(cycle.statementDate)} · factures jusqu’au ${formatDateLong(cycle.invoiceDeadline)}`
              : `aperçu — envoi le ${formatDateLong(cycle.statementDate)}`}
          </span>
        </div>
        {user.role === 'admin' && (
          <form action={envoyerMaintenant} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="mois" value={cycle.month} />
            {/* Groupes à traiter : rien de coché = tout le monde. Les autres
                restent validés et partiront avec un envoi suivant. */}
            {[...INTERVENANTS, SANS_TYPE].map((g) =>
              parGroupe.get(g) ? (
                <label
                  key={g}
                  className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-navy"
                >
                  <input type="checkbox" name="groupe" value={g} />
                  {g === SANS_TYPE ? 'Sans type' : INTERVENANT_PLURIEL[g as Intervenant]} ({parGroupe.get(g)})
                </label>
              ) : null
            )}
            <SubmitButton size="sm" variant="secondary" pendingLabel="Envoi…">
              <Send size={14} />
              {envoye ? 'Renvoyer les lignes ajoutées' : 'Envoyer les bordereaux maintenant'}
            </SubmitButton>
          </form>
        )}
      </div>
      {user.role === 'admin' && parGroupe.size > 1 && (
        <p className="-mt-2 mb-4 text-xs text-muted">
          Cochez un ou plusieurs groupes pour n’envoyer que leurs bordereaux ; sans case cochée,
          tout le monde part.
        </p>
      )}

      <nav className="mb-4 flex flex-wrap gap-1.5 border-b border-line pb-3 text-sm" aria-label="Période de règlement">
        {(
          [
            ['payer', `À payer ce mois-ci (${visibles.length})`],
            ['suivant', `Échéancier ${suiv.label.split(' ')[0]} (${entreesSuivant.length})`],
            ['futurs', `Échéanciers futurs (${entreesFutures.length})`],
            ['historique', `Historique des paiements (${historique.length})`],
          ] as const
        ).map(([k, libelle]) => (
          <a
            key={k}
            href={`/validation/bordereaux?mois=${cycle.month}${suffixe}${k === 'payer' ? '' : `${surOnglet}${k}`}`}
            className={`rounded-lg border px-3 py-1.5 font-medium ${
              onglet === k ? 'border-navy bg-navy text-white' : 'border-line text-navy hover:bg-cream-muted'
            }`}
          >
            {libelle}
          </a>
        ))}
      </nav>

      {onglet === 'suivant' || onglet === 'futurs' ? (
        <>
          <p className="mb-4 rounded-lg border border-line bg-cream-muted px-4 py-2.5 text-xs text-navy/80">
            {onglet === 'suivant'
              ? `Prestations déclarées ou validées dont le paiement est programmé en ${suiv.label}, d’après l’échéancier de chaque personne. Elles ne sont pas payées en ${cycle.label} : montants prévisionnels, nets inchangés.`
              : 'Prestations déclarées ou validées dont le règlement tombe sur un mois plus lointain, d’après l’échéancier de chaque personne.'}{' '}
            Total prévisionnel : <strong>{money(somme(onglet === 'suivant' ? entreesSuivant : entreesFutures))}</strong>.
          </p>
          {(onglet === 'suivant' ? entreesSuivant : entreesFutures).length === 0 ? (
            <EmptyState title={onglet === 'suivant' ? `Rien de programmé en ${suiv.label}` : 'Aucun échéancier plus lointain'} />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-cream-muted text-left text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-3 font-medium">Prestataire</th>
                      <th className="px-4 py-3 text-right font-medium">Prévisionnel</th>
                      {user.role === 'manager' && <th className="px-4 py-3 text-right font-medium">Dont vous</th>}
                      <th className="px-4 py-3 font-medium">Règlement</th>
                      <th className="px-4 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {(onglet === 'suivant' ? entreesSuivant : entreesFutures).map(([id, v]) => (
                      <LigneBordereau
                        key={id}
                        nom={`${v.nom}${v.type ? ` · ${INTERVENANT_LABEL[v.type]}` : ''} — payé en ${v.versement}`}
                        salarie={v.salarie}
                        enAttente={v.enAttente}
                        total={v.total}
                        sienne={v.sienne}
                        montrerSienne={user.role === 'manager'}
                        lignes={v.lignes}
                        facture={null}
                        statementId={null}
                        relanceCount={0}
                        attendue={false}
                        envoye={false}
                        objetMessage={`Prestations de ${cycle.label}`}
                        relancer={relancer}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      ) : onglet === 'historique' ? (
        <>
          <p className="mb-4 rounded-lg border border-line bg-cream-muted px-4 py-2.5 text-xs text-navy/80">
            Bordereaux des mois précédents, déjà envoyés ou réglés (le plus récent d’abord).
          </p>
          {historique.length === 0 ? (
            <EmptyState title="Aucun paiement sur les mois précédents" />
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-cream-muted text-left text-xs uppercase tracking-wide text-muted">
                    <tr>
                      <th className="px-4 py-3 font-medium">Mois</th>
                      <th className="px-4 py-3 font-medium">Prestataire</th>
                      <th className="px-4 py-3 text-right font-medium">Montant</th>
                      <th className="px-4 py-3 font-medium">Facture</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/60">
                    {historique.map((h) => (
                      <tr key={h.id}>
                        <td className="px-4 py-2.5 capitalize text-navy/80">{cycleForMonth(h.cycle_month).label}</td>
                        <td className="px-4 py-2.5 font-medium text-navy">{h.provider?.legal_name ?? '—'}</td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-semibold text-navy">{money(Number(h.total_ht))}</td>
                        <td className="px-4 py-2.5 text-xs text-muted">
                          {h.invoice ? `${h.invoice.number} · ${h.invoice.status === 'paid' ? 'payée' : h.invoice.status}` : h.status === 'sent' ? 'bordereau envoyé' : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      ) : (
      <>
      {parGroupe.size > 1 && (
        <nav className="mb-4 flex flex-wrap gap-1.5 text-xs">
          {[null, ...INTERVENANTS, SANS_TYPE].map((g) =>
            g === null || parGroupe.get(g) ? (
              <a
                key={g ?? 'tous'}
                href={`/validation/bordereaux?mois=${cycle.month}${suffixe}${g ? `&type=${g}` : ''}`}
                className={`rounded-full border px-2.5 py-1 ${
                  (groupeFiltre ?? null) === g
                    ? 'border-navy bg-navy text-white'
                    : 'border-line text-navy hover:bg-cream-muted'
                }`}
              >
                {g === null
                  ? `Tous (${visibles.length})`
                  : g === SANS_TYPE
                    ? `Sans type (${parGroupe.get(g)})`
                    : `${INTERVENANT_PLURIEL[g as Intervenant]} (${parGroupe.get(g)})`}
              </a>
            ) : null
          )}
        </nav>
      )}

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <StatTile
          label="Montant du mois"
          value={money(round2(visibles.reduce((s, [, v]) => s + v.total, 0)))}
          sub={`${visibles.length} personne(s)`}
          accent="brand"
        />
        <StatTile
          label="Encore à valider"
          value={String(enAttente)}
          sub={enAttente ? 'hors bordereau si non validées à temps' : '—'}
          accent={enAttente ? 'amber' : 'slate'}
        />
        <StatTile
          label="Factures reçues"
          value={`${recus} / ${independants.length}`}
          accent={recus === independants.length ? 'emerald' : 'amber'}
        />
      </div>

      {aPorter.length > 0 && (
        <Card className="mb-6 overflow-hidden">
          <div className="border-b border-line bg-cream-muted px-4 py-3 sm:px-5">
            <p className="text-sm font-semibold text-navy">
              {aPorter.length} échéance{aPorter.length > 1 ? 's' : ''} de contrat à porter sur le mois
            </p>
            <p className="mt-0.5 text-xs text-muted">
              Elles ne s’ajoutent plus d’elles-mêmes, pour ne pas doubler ce que la personne a
              déclaré de son côté. Vérifiez que le travail n’est pas déjà dans son bordereau, puis
              ajoutez-la.
            </p>
          </div>
          <ul className="divide-y divide-line/60">
            {aPorter.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
                <span className="min-w-0">
                  <span className="text-sm font-medium text-navy">{e.providerNom}</span>
                  <span className="block text-xs text-muted">
                    {e.label} — échéance du {formatDateLong(e.dueDate)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-3">
                  <span className="text-sm font-semibold text-navy">{money(e.montant)}</span>
                  <form action={porterEcheance}>
                    <input type="hidden" name="instalment_id" value={e.id} />
                    <SubmitButton size="sm" variant="secondary" pendingLabel="…">
                      Ajouter
                    </SubmitButton>
                  </form>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {reportes.length > 0 && (
        /* Échéancier de Nolwenn : les tuteurs et coachs Medibox n'ont pas de
           versement en novembre. Leurs lignes restent validées, sans
           bordereau ; celui du mois suivant les reprend toutes. */
        <p className="mb-4 rounded-lg border border-line bg-cream-muted px-4 py-2.5 text-xs text-navy/80">
          Pas de versement pour {cycle.label} pour {reportes.length} personne{reportes.length > 1 ? 's' : ''}
          (échéancier de leur groupe, ou tuteurs et coachs Medibox) : leurs prestations validées
          partent avec un bordereau suivant{' '}
          ({[...new Set(reportes.map(([, v]) => v.versement?.label))].join(', ')}). Les autres restent
          payés ce mois-ci.
        </p>
      )}

      {visibles.length > 0 && (
        <Suspense fallback={null}>
          <RecherchePrestataire className="mb-4" />
        </Suspense>
      )}

      {visibles.length === 0 ? (
        <EmptyState
          title={`Rien de déclaré pour ${cycle.label}`}
          description={
            envoye
              ? undefined
              : `Les bordereaux partent le ${formatDateLong(cycle.statementDate)}. D'ici là, les prestations déclarées apparaissent ici au fur et à mesure.`
          }
        />
      ) : affiches.length === 0 ? (
        <EmptyState title={`Personne ne correspond à « ${cherche} » sur ce mois`} />
      ) : (
        <>
        {!envoye && (
          /* L'onglet annonçait « aperçu » et n'affichait rien : Nolwenn
             comparait son tableur à une page vide. On montre donc ce que
             chacun recevra, en disant clairement que rien n'est encore
             parti et que l'écart vient des lignes pas encore validées. */
          <p className="mb-3 rounded-lg border border-gold/40 bg-gold/10 px-4 py-2.5 text-xs text-navy/80">
            Aperçu : voici ce que chacun recevra le {formatDateLong(cycle.statementDate)}, en
            l’état. Rien n’est encore envoyé, et les prestations qui restent à valider d’ici là
            n’y figureront pas.
          </p>
        )}
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-cream-muted text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3 font-medium">Prestataire</th>
                  <th className="px-4 py-3 text-right font-medium">
                    {uniteBordereau ? `Bordereau ${uniteBordereau}` : 'Bordereau'}
                  </th>
                  {user.role === 'manager' && <th className="px-4 py-3 text-right font-medium">Dont vous</th>}
                  <th className="px-4 py-3 font-medium">Facture</th>
                  <th className="px-4 py-3 text-right font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {affiches.map(([id, v]) => {
                  const st = bordereaux.get(id)
                  const facture = st?.invoice ?? null
                  return (
                    <LigneBordereau
                      key={id}
                      nom={`${v.nom}${v.type ? ` · ${INTERVENANT_LABEL[v.type]}` : ''}${v.reporte ? ` — payé en ${v.versement?.label ?? ''}` : ''}`}
                      salarie={v.salarie}
                      enAttente={v.enAttente}
                      total={st?.total_ht ?? v.total}
                      sienne={v.sienne}
                      montrerSienne={user.role === 'manager'}
                      lignes={v.lignes}
                      facture={facture}
                      statementId={st?.id ?? null}
                      relanceCount={st?.reminder_count ?? 0}
                      attendue={envoye && !v.salarie && !v.reporte && (!facture || facture.status === 'issued')}
                      envoye={envoye}
                      objetMessage={`Bordereau de ${cycle.label}`}
                      relancer={relancer}
                    />
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
        </>
      )}
      </>
      )}
    </>
  )
}