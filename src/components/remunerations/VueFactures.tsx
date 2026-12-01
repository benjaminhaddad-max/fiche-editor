import Link from 'next/link'
import { RefreshCw } from 'lucide-react'
import { ARattacher } from '@/components/admin/ARattacher'
import { InvoiceTable, type AdminInvoiceRow } from '@/components/admin/InvoiceTable'
import { MiscInvoiceUpload } from '@/components/admin/MiscInvoiceUpload'
import { fournisseursPourDepot } from '@/lib/invoice/misc'
import { getSessionUser } from '@/lib/auth'
import { FacturesHorsPlateforme } from '@/components/admin/FacturesHorsPlateforme'
import { facturesHorsPlateforme } from '@/lib/invoice/hors-plateforme'
import { Card, EmptyState } from '@/components/ui/Page'
import { SubmitButton } from '@/components/ui/SubmitButton'
import { actualiserPaiements } from '@/app/(app)/admin/factures/actions'
import { money } from '@/lib/format'
import { chercherDoublons } from '@/lib/invoice/doublons'
import { avecNetConvenu, modeleDeLaNote, netAuteur, type ProfilDA } from '@/lib/invoice/net-auteur'
import { facturesBloquees } from '@/lib/invoice/bloquees'
import { FacturesBloquees } from '@/components/validation/FacturesBloquees'
import { getManagers } from '@/lib/queries'
import { createServerSupabase } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { estAuteur, type AiCheck, type Employment, type InvoiceStatus, type PennylaneStatus } from '@/lib/types'
import { activeBrand, activeBrandScope, activeBrandId } from '@/lib/brand/actif'

interface Row {
  id: string
  number: string
  status: InvoiceStatus
  kind: 'platform' | 'misc'
  issue_date: string
  subtotal_ht: number
  total_ttc: number
  pennylane_status: PennylaneStatus
  pennylane_error: string | null
  pdf_source: string
  da_model: string | null
  net_convenu: number | null
  pdf_path: string | null
  channel: string | null
  inbound_from: string | null
  inbound_match: string | null
  ai_check: AiCheck | null
  ecart_valide_at: string | null
  provider: ({ legal_name: string; user_id: string | null; employment_type: Employment } & ProfilDA) | null
  apporteur: { full_name: string } | null
  lignes: { total_ht: number; pay_basis: string | null }[]
  /** Lignes de la facture : celles sans prestation sont des régularisations. */
  lignesFacture: { total_ht: number; mission_id: string | null }[]
}

/**
 * Les quatre temps d'une facture, dans l'ordre où on les traverse.
 *
 * L'écran en montrait trois mélangés — « transmises », « validées »,
 * « payées » — avec l'état Pennylane dans une colonne à part, si bien qu'on
 * ne savait pas ce qu'il restait à faire ni dans quel ordre. Les étapes sont
 * numérotées, et chacune dit le geste qui la fait avancer.
 */
/**
 * Les quatre temps d'une facture, dans l'ordre où on les traverse.
 *
 * L'étape dépend de deux choses : notre statut, et ce que la comptabilité
 * en a fait. Les confondre donnait un onglet « En comptabilité » rempli de
 * factures que Pennylane venait de refuser — et personne ne savait plus
 * s'il fallait recliquer.
 */
const ONGLETS = {
  transmises: { label: 'Reçues', ou: (r: AdminInvoiceRow) => r.status === 'sent' },
  echec: {
    label: 'Envoi à refaire',
    ou: (r: AdminInvoiceRow, compta: boolean) =>
      compta && r.status === 'validated' && r.pennylane_status !== 'synced',
  },
  // Sans comptabilité, une facture vérifiée n'attend plus que son virement.
  compta: {
    label: 'En comptabilité',
    ou: (r: AdminInvoiceRow, compta: boolean) =>
      r.status === 'validated' && (!compta || r.pennylane_status === 'synced'),
  },
  payees: { label: 'Payées', ou: (r: AdminInvoiceRow) => r.status === 'paid' },
  attente: { label: 'En attente du PDF', ou: (r: AdminInvoiceRow) => r.status === 'issued' },
} as const

/** Les factures reçues, à valider puis à envoyer dans Pennylane. */
export async function VueFactures({ onglet }: { onglet?: string }) {
  const supabase = await createServerSupabase()

  const [{ data }, { data: cats }, managers] = await Promise.all([
    supabase
      .from('inv_invoices')
      .select(
        `id, number, status, kind, issue_date, subtotal_ht, da_model, net_convenu, pdf_path, total_ttc, pennylane_status, pennylane_error,
         pdf_source, channel, inbound_from, inbound_match, ai_check, ecart_valide_at,
         provider:inv_providers(legal_name, user_id, employment_type, da_model, tax_residence_country, a1_number, a1_start, a1_end),
         apporteur:inv_users!inv_invoices_submitted_by_fkey(full_name),
         lignes:inv_missions!inv_missions_invoice_id_fkey(total_ht, pay_basis),
         lignesFacture:inv_invoice_lines(total_ht, mission_id)`
      )
      .eq('brand', (await activeBrandId()))
      .order('issue_date', { ascending: false }),
    supabase
      .from('inv_categories')
      .select('id, name')
      .in('brand', (await activeBrandScope()))
      .eq('is_active', true)
      .order('sort_order'),
    getManagers(),
  ])

  const rows: AdminInvoiceRow[] = ((data ?? []) as unknown as Row[]).map((r) => ({
    ...r,
    provider: r.provider?.legal_name ?? '—',
    sansCompte: !r.provider?.user_id,
    apportePar: r.apporteur?.full_name ?? null,
    auteur: estAuteur(r.provider?.employment_type)
      ? avecNetConvenu(r.net_convenu, netAuteur([
          ...(r.lignes ?? []),
          // Une régularisation ajoutée par l'administration est en brut.
          ...(r.lignesFacture ?? [])
            .filter((l) => !l.mission_id)
            .map((l) => ({ total_ht: Number(l.total_ht), pay_basis: 'brut' })),
        ], modeleDeLaNote(r, r.provider).modele))
      : null,
  }))

  const marque = await activeBrand()
  const compta = marque.comptabilite
  const par = (cle: keyof typeof ONGLETS) => rows.filter((r) => ONGLETS[cle].ou(r, compta))
  const courant = (onglet === 'diverses'
    ? 'diverses'
    : onglet && onglet in ONGLETS
      ? onglet
      : par('transmises').length
        ? 'transmises'
        : par('echec').length
          ? 'echec'
          : 'compta') as keyof typeof ONGLETS | 'diverses'

  const transmises = par('transmises')
  const aEnvoyer = par('echec')
  const enCompta = par('compta')
  const inbound = marque.inboundEmail
  const etapeReglement = compta ? '2 — En comptabilité' : '2 — À payer'

  // Arrivées par email sans qu'on sache de qui : elles attendent un manager.
  const brutes = (data ?? []) as unknown as Row[]
  // Ou à un groupe d'échéancier (les preneurs de notes, sans compte).
  const { data: grp } = await createServiceClient()
    .from('inv_echeancier_groupes')
    .select('id, name')
    .eq('brand', await activeBrandId())
    .order('name')
  const groupes = (grp ?? []) as { id: string; name: string }[]
  const aRattacher = brutes
    .filter((r) => r.channel === 'email' && !r.inbound_match && r.status === 'sent')
    .map((r) => ({
      id: r.id,
      number: r.number,
      issue_date: r.issue_date,
      total_ttc: Number(r.total_ttc),
      inbound_from: r.inbound_from,
      fournisseur: r.provider?.legal_name ?? '—',
    }))

  const liste = courant === 'diverses' ? rows.filter((r) => r.kind === 'misc') : par(courant)

  // Avant de valider, on regarde si la comptabilité porte déjà ce montant.
  const doublons = await chercherDoublons(
    liste
      .filter((r) => r.status === 'sent')
      .map((r) => ({ id: r.id, provider: r.provider, total_ttc: Number(r.total_ttc), issue_date: r.issue_date })),
    {
      plateforme: rows.map((r) => ({
        id: r.id,
        provider: r.provider,
        total_ttc: Number(r.total_ttc),
        issue_date: r.issue_date,
      })),
    }
  )
  const gestes =
    courant === 'transmises' || courant === 'echec' || courant === 'diverses'
      ? (['pennylane', 'payer'] as const)
      : courant === 'compta'
        ? (['payer'] as const)
        : ([] as const)

  const bloquees = compta ? await facturesBloquees() : []

  return (
    <>
      <FacturesBloquees factures={bloquees} />
      {/* Ce qu'il faut faire maintenant, et ce que ça représente. Le reste
          du mois se lit en dessous ; ici on ne dit qu'une chose. */}
      <div className="mb-6 overflow-hidden rounded-xl border border-line bg-white">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-line bg-cream-muted px-5 py-4">
          <div className="min-w-0">
            <p className="ds-eyebrow">Prochaine étape</p>
            <p className="mt-1 font-display text-lg text-navy">
              {!compta
                ? transmises.length + enCompta.length > 0
                  ? `${transmises.length} à vérifier, ${enCompta.length} à payer`
                  : 'Rien en attente de votre part'
                : transmises.length + aEnvoyer.length > 0
                  ? `${transmises.length + aEnvoyer.length} facture${transmises.length + aEnvoyer.length > 1 ? 's' : ''} en route vers la comptabilité`
                  : 'Rien en attente de votre part'}
            </p>
            <p className="mt-0.5 text-sm text-muted">
              {!compta
                ? 'Vérifiez les factures reçues, puis marquez-les payées une fois le virement fait.'
                : transmises.length > 0 || aEnvoyer.length > 0
                ? `${money([...transmises, ...aEnvoyer].reduce((s, r) => s + Number(r.total_ttc), 0))} — elles partent en comptabilité demain matin toutes seules. Le bouton ne sert qu’à ne pas attendre.`
                : 'Tout est en comptabilité. Les paiements remontent ensuite tout seuls.'}
            </p>
          </div>
          {compta && (
            <form action={actualiserPaiements}>
              <SubmitButton variant="secondary" pendingLabel="Relecture…">
                <RefreshCw size={15} />
                Actualiser les paiements
              </SubmitButton>
            </form>
          )}
        </div>
        <div className="grid divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {[
            ['1 — Reçues, à vérifier', transmises],
            ...(compta ? [['Envoi à refaire', aEnvoyer]] : []),
            [etapeReglement, enCompta],
          ].map(([label, lot]) => (
            <div key={label as string} className="px-5 py-3">
              <p className="text-xs uppercase tracking-wide text-muted">{label as string}</p>
              <p className="font-display mt-1 text-xl font-semibold text-navy">
                {money((lot as AdminInvoiceRow[]).reduce((s, r) => s + Number(r.total_ttc), 0))}
              </p>
              <p className="text-xs text-muted">
                {(lot as AdminInvoiceRow[]).length} facture{(lot as AdminInvoiceRow[]).length > 1 ? 's' : ''}
              </p>
            </div>
          ))}
        </div>
      </div>

      <div className="mb-5 flex flex-wrap gap-2">
        {(
          [
            ['transmises', '1 — Reçues', transmises.length],
            ...(compta ? ([['echec', 'Envoi à refaire', aEnvoyer.length]] as const) : []),
            ['compta', etapeReglement, enCompta.length],
            ['payees', '3 — Payées', 0],
            ['diverses', 'Factures fournisseurs', 0],
            ['attente', 'En attente de leur PDF', par('attente').length],
          ] as const
        ).map(([cle, label, compte]) => (
          <Link
            key={cle}
            href={`/remunerations?vue=factures&onglet=${cle}`}
            className={`rounded-full border px-3.5 py-1.5 text-sm transition-colors ${
              courant === cle
                ? 'border-navy bg-navy font-medium text-cream'
                : 'border-line bg-white text-navy/70 hover:bg-cream-muted'
            }`}
          >
            {label}
            {compte > 0 && <span className="ml-1.5 text-xs opacity-80">{compte}</span>}
          </Link>
        ))}
      </div>

      <ARattacher factures={aRattacher} managers={managers} groupes={groupes} />

      {courant === 'diverses' && (
        <>
          <Card className="mb-6 p-5">
            <MiscInvoiceUpload
              categories={cats ?? []}
              inboundAddress={inbound}
              fournisseurs={(await getSessionUser())?.role === 'admin' ? await fournisseursPourDepot() : undefined}
            />
          </Card>
          <FacturesHorsPlateforme factures={await facturesHorsPlateforme()} />
        </>
      )}

      {liste.length === 0 ? (
        <EmptyState title="Aucune facture ici" />
      ) : (
        <InvoiceTable rows={liste} gestes={[...gestes]} doublons={Object.fromEntries(doublons)} compta={compta} />
      )}
    </>
  )
}
