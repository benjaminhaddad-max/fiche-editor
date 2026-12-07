import { deliver } from '@/lib/email/notify'
import { templates } from '@/lib/email/templates'
import { INVOICE_DAYS, type BillingCycle } from '@/lib/cycle'
import { addDays } from '@/lib/format'
import { round2 } from '@/lib/format'
import { createServiceClient } from '@/lib/supabase/service'
import { isSalaried, type Employment } from '@/lib/types'
import { activeBrandId } from '@/lib/brand/actif'
import { champsManquants } from '@/lib/profil'
import { generateAndStorePdf } from '@/lib/invoice/store'
import type { Provider } from '@/lib/types'
import { versementCeMois } from '@/lib/echeancier'
import { dansLesGroupes } from '@/lib/intervenant'
import { appliquerLissages } from '@/lib/lissage'

export interface EnvoiBordereaux {
  bordereaux: number
  salaries: number
  promues: number
  montant: number
  /** Tuteurs et coachs dont le mois est reporté au versement suivant. */
  reportes: number
}

/**
 * Établit et envoie le bordereau global du mois : pour chaque prestataire,
 * toutes ses prestations validées, tous pôles et tous managers confondus.
 *
 * Les lignes que le manager a validées pendant la vérification sont
 * considérées comme définitives : la vérification est terminée, il n'y a
 * plus d'étape à attendre. L'administration peut toujours refuser une ligne
 * avant la facture.
 *
 * Un vacataire ou un alternant ne reçoit pas de bordereau à facturer : on le
 * prévient que ses éléments partent à la paie.
 *
 * Idempotent : une prestation déjà rattachée à un bordereau ne l'est pas deux
 * fois, et un bordereau déjà facturé n'est pas rouvert.
 */
/**
 * Produit la facture d'un bordereau, quand c'est à nous de la produire.
 *
 * Elle n'est pas bloquante : un échec laisse le prestataire la générer
 * lui-même depuis son espace, comme avant.
 */
async function facturerDepuisBordereau(
  db: ReturnType<typeof createServiceClient>,
  providerId: string,
  statementId: string
): Promise<boolean> {
  const { data: fiche } = await db
    .from('inv_providers')
    .select(
      'invoice_mode, employment_type, legal_name, siret, address_line1, postal_code, city, iban, phone, social_security_number'
    )
    .eq('id', providerId)
    .maybeSingle()
  if (!fiche || fiche.invoice_mode !== 'generated') return false
  if (champsManquants(fiche as unknown as Provider).length > 0) return false

  const { data: lignes } = await db
    .from('inv_missions')
    .select('id')
    .eq('statement_id', statementId)
    .is('invoice_id', null)
  const ids = (lignes ?? []).map((l) => (l as { id: string }).id)
  if (ids.length === 0) return false

  try {
    const { data: invoiceId, error } = await db.rpc('inv_create_invoice', {
      p_provider_id: providerId,
      p_mission_ids: ids,
    })
    if (error || !invoiceId) throw new Error(error?.message ?? 'création impossible')

    const now = new Date().toISOString()
    await db
      .from('inv_invoices')
      .update({ statement_id: statementId, status: 'sent', sent_at: now })
      .eq('id', invoiceId as string)
    await db.from('inv_statements').update({ invoice_id: invoiceId as string, status: 'invoiced' }).eq('id', statementId)
    try {
      await generateAndStorePdf(invoiceId as string)
    } catch (err) {
      console.error('[bordereaux:pdf]', invoiceId, err)
    }
    return true
  } catch (err) {
    console.error('[bordereaux:facture]', providerId, err)
    return false
  }
}

/**
 * La facture de commissions déposée sur HubDiploma devient la facture du mois.
 *
 * Seulement quand elle couvre tout le bordereau : une ligne d'un autre pôle à
 * côté, et le PDF ne dit plus le bon total. On retombe alors sur le chemin
 * normal, une seule facture par mois, et le PDF reste en pièce sur la ligne.
 */
async function facturerDepuisDepot(
  db: ReturnType<typeof createServiceClient>,
  providerId: string,
  statementId: string
): Promise<boolean> {
  const { data } = await db
    .from('inv_missions')
    .select('id, commission_pdf_path, commission_pdf_name, commission_ai_check')
    .eq('statement_id', statementId)
    .is('invoice_id', null)
  const lignes = (data ?? []) as {
    id: string
    commission_pdf_path: string | null
    commission_pdf_name: string | null
    commission_ai_check: unknown
  }[]
  if (lignes.length !== 1 || !lignes[0].commission_pdf_path) return false
  const depot = lignes[0]

  try {
    const { data: invoiceId, error } = await db.rpc('inv_create_invoice', {
      p_provider_id: providerId,
      p_mission_ids: [depot.id],
    })
    if (error || !invoiceId) throw new Error(error?.message ?? 'création impossible')

    const now = new Date().toISOString()
    await db
      .from('inv_invoices')
      .update({
        statement_id: statementId,
        status: 'sent',
        sent_at: now,
        pdf_path: depot.commission_pdf_path,
        pdf_source: 'uploaded',
        uploaded_filename: depot.commission_pdf_name,
        uploaded_at: now,
        ai_check: depot.commission_ai_check,
      })
      .eq('id', invoiceId as string)
    await db.from('inv_statements').update({ invoice_id: invoiceId as string, status: 'invoiced' }).eq('id', statementId)
    return true
  } catch (err) {
    console.error('[bordereaux:depot]', providerId, err)
    return false
  }
}

export async function envoyerBordereaux(
  cycle: BillingCycle,
  auteurId?: string | null,
  /** Une date limite repoussée, quand l'envoi lui-même a pris du retard. */
  opts: {
    deadline?: string
    /**
     * Ne traiter que ces types d'intervenant (prof, tuteur, coach…, ou
     * « aucun » pour les fiches pas classées). Vide : tout le monde. Les
     * autres restent validés, sans bordereau : un envoi suivant les reprend.
     */
    groupes?: readonly string[]
  } = {}
): Promise<EnvoiBordereaux> {
  const limite = opts.deadline ?? cycle.invoiceDeadline
  const db = createServiceClient()
  const now = new Date().toISOString()

  // ---- 1. Fin de la vérification : les validations des managers sont acquises.
  // La borne d'école n'est pas décorative ici : sans elle, cette mise à jour
  // valide d'un coup les prestations des deux écoles, et le regroupement qui
  // suit les mêle dans un même bordereau.
  const ecole = (await activeBrandId())
  // Envoi limité à certains groupes : on ne valide que leurs lignes, les
  // autres attendent leur propre envoi (ou celui du 1er).
  let duGroupe: string[] | null = null
  if (opts.groupes && opts.groupes.length > 0) {
    const { data: fiches } = await db
      .from('inv_providers')
      .select('id, intervenant_type')
      .eq('brand', ecole)
    duGroupe = ((fiches ?? []) as { id: string; intervenant_type: string | null }[])
      .filter((f) => dansLesGroupes(f.intervenant_type, opts.groupes))
      .map((f) => f.id)
    if (duGroupe.length === 0) return { bordereaux: 0, salaries: 0, promues: 0, montant: 0, reportes: 0 }
  }
  let promotion = db
    .from('inv_missions')
    .update({ status: 'approved', admin_approved_at: now, admin_approved_by: auteurId ?? null })
    .eq('brand', ecole)
    .eq('status', 'manager_approved')
    .lte('start_date', cycle.periodEnd)
    .is('invoice_id', null)
    // Reportée à la main à un échéancier plus tard : elle reste dans la
    // validation, où l'on voit encore son mois et où l'on peut le changer.
    .or(`bordereau_mois.is.null,bordereau_mois.lte.${cycle.month}`)
  if (duGroupe) promotion = promotion.in('provider_id', duGroupe)
  // Bordereau du mois déjà facturé : on ne peut plus y ajouter de ligne, la
  // boucle plus bas le saute. Promue quand même, la ligne s'affichait
  // « Validée — facturable » sans rien à facturer (cas Élise Morele Schmid,
  // rattrapage du 25/11/2026). Elle reste validée par le manager, et le
  // bordereau du mois suivant la reprend.
  const { data: enAttente } = await db
    .from('inv_missions')
    .select('provider_id')
    .eq('brand', ecole)
    .eq('status', 'manager_approved')
    .lte('start_date', cycle.periodEnd)
    .is('invoice_id', null)
  const concernes = [...new Set(((enAttente ?? []) as { provider_id: string }[]).map((m) => m.provider_id))]
  const { data: dejaFactures } = concernes.length
    ? await db
        .from('inv_statements')
        .select('provider_id')
        .eq('cycle_month', cycle.month)
        .eq('status', 'invoiced')
        .in('provider_id', concernes)
    : { data: [] }
  const exclus = ((dejaFactures ?? []) as { provider_id: string }[]).map((s) => s.provider_id)
  if (exclus.length > 0) promotion = promotion.not('provider_id', 'in', `(${exclus.join(',')})`)
  const { data: promues } = await promotion.select('id')

  // ---- 1 bis. Étalements : les missions étalées sortent du bordereau, la part
  // du mois y entre à la place, sur la fiche de celui qui facture.
  await appliquerLissages(db, ecole, cycle, auteurId)

  // ---- 2. Lignes à regrouper.
  const { data: lignes } = await db
    .from('inv_missions')
    .select('id, provider_id, total_ht, bordereau_mois, provider:inv_providers(employment_type, tags, intervenant_type, groupe:inv_echeancier_groupes(mois_sans_versement))')
    .eq('brand', ecole)
    .eq('status', 'approved')
    .is('invoice_id', null)
    .is('statement_id', null)
    .is('payroll_batch_id', null)
    .lte('start_date', cycle.periodEnd)

  const parPresta = new Map<string, { ids: string[]; total: number; employment: Employment }>()
  // Tuteurs et coachs Medibox : pas de versement certains mois (novembre).
  // Leurs lignes restent sans bordereau ; celui du mois suivant les reprend.
  const reportes = new Set<string>()
  for (const l of (lignes ?? []) as unknown as {
    id: string
    provider_id: string
    total_ht: number
    bordereau_mois: string | null
    provider: { employment_type: Employment; tags: string[] | null; intervenant_type: string | null; groupe: { mois_sans_versement: number[] } | null } | null
  }[]) {
    if (!dansLesGroupes(l.provider?.intervenant_type, opts.groupes)) continue
    // Ou reportée à la main à un échéancier plus tard (page de validation).
    if (!versementCeMois(cycle.month, l.provider, ecole) || (l.bordereau_mois && l.bordereau_mois > cycle.month)) {
      reportes.add(l.provider_id)
      continue
    }
    const cur = parPresta.get(l.provider_id) ?? {
      ids: [],
      total: 0,
      employment: l.provider?.employment_type ?? 'independant',
    }
    cur.ids.push(l.id)
    cur.total += Number(l.total_ht)
    parPresta.set(l.provider_id, cur)
  }

  let bordereaux = 0
  let salaries = 0
  let montant = 0

  for (const [providerId, { ids, total, employment }] of parPresta) {
    const { data: p } = await db
      .from('inv_providers')
      .select('user:inv_users!inv_providers_user_id_fkey(email, full_name, is_active)')
      .eq('id', providerId)
      .maybeSingle()
    const dest = (p as unknown as { user: { email: string; full_name: string; is_active: boolean } | null } | null)?.user

    if (isSalaried(employment)) {
      salaries++
      const avis = (await templates()).statementSent({
        providerName: dest?.full_name ?? '',
        total: round2(total),
        lines: ids.length,
        label: cycle.label,
        deadline: limite,
        paymentDate: cycle.paymentDate,
        salaried: true,
      })
      // Une fois par mois et par personne. Les lignes d'un salarié ne
      // reçoivent pas de bordereau : le rattrapage quotidien (cron du cycle)
      // les retrouvait chaque matin et renvoyait l'avis. Régis Philippeau,
      // Danial, Sarah Quero et Mhaude Yapo l'ont reçu sept jours de suite
      // en décembre 2026. Le journal des envois fait foi : l'objet porte le mois.
      const { count: dejaPrevenu } = await db
        .from('inv_email_log')
        .select('id', { count: 'exact', head: true })
        .eq('template', 'payroll_notice')
        .eq('provider_id', providerId)
        .eq('subject', avis.subject)
        .eq('status', 'sent')
      if (dest?.is_active && !dejaPrevenu) {
        await deliver({
          to: { email: dest.email, name: dest.full_name },
          ...avis,
          template: 'payroll_notice',
          entityType: 'provider',
          entityId: providerId,
          providerId,
        })
      }
      continue
    }

    const { data: existant } = await db
      .from('inv_statements')
      .select('id, status, total_ht')
      .eq('provider_id', providerId)
      .eq('cycle_month', cycle.month)
      .maybeSingle()
    if (existant?.status === 'invoiced') continue

    const valeurs = {
      provider_id: providerId,
      cycle_month: cycle.month,
      period_start: cycle.periodStart,
      period_end: cycle.periodEnd,
      statement_date: cycle.statementDate,
      invoice_deadline: limite,
      payment_start: cycle.paymentDate,
      payment_end: cycle.paymentDate,
      status: 'sent',
      total_ht: round2(Number(existant?.total_ht ?? 0) + total),
      sent_at: now,
    }
    const { data: bordereau, error } = existant
      ? await db.from('inv_statements').update(valeurs).eq('id', existant.id).select('id').single()
      : await db.from('inv_statements').insert(valeurs).select('id').single()
    if (error || !bordereau) {
      console.error('[bordereaux]', providerId, error?.message)
      continue
    }

    await db.from('inv_missions').update({ statement_id: bordereau.id }).in('id', ids)

    // La facture se fabrique ici, pas chez le prestataire.
    //
    // Il recevait son bordereau, puis devait cliquer « générer et
    // transmettre ». Entre les deux, rien ne garantissait qu'il prenne tout :
    // Pratchi, Clara et Yunus se sont retrouvés avec deux factures pour un
    // même mois. Le bordereau dit déjà quoi facturer, à l'euro près — il n'y
    // a rien à décider, donc rien à cliquer.
    //
    // Seulement pour qui laisse la plateforme produire sa facture : celui
    // qui dépose la sienne garde la main. Et seulement si sa fiche est
    // complète, sinon on émettrait un document sans SIRET ni IBAN.
    const facturePrete = isSalaried(employment)
      ? false
      : (await facturerDepuisDepot(db, providerId, bordereau.id)) ||
        (await facturerDepuisBordereau(db, providerId, bordereau.id))

    // Le total fait foi à partir des lignes réellement rattachées.
    //
    // « approved » et « invoiced » : la facture vient peut-être d'être
    // produite trois lignes plus haut, et elle fait passer les lignes en
    // « invoiced ». Ne compter que les « approved » revenait alors à
    // n'en compter aucune — le bordereau de Caroline annonçait 0,00 €
    // pour 280 € de prestations, et sa facture était pourtant juste.
    // Seules les lignes refusées ou contestées restent dehors.
    const { data: rattachees } = await db
      .from('inv_missions')
      .select('total_ht')
      .eq('statement_id', bordereau.id)
      .in('status', ['approved', 'invoiced'])
    valeurs.total_ht = round2((rattachees ?? []).reduce((s, m) => s + Number(m.total_ht), 0))
    await db.from('inv_statements').update({ total_ht: valeurs.total_ht }).eq('id', bordereau.id)

    bordereaux++
    montant += total

    if (dest?.is_active) {
      await deliver({
        to: { email: dest.email, name: dest.full_name },
        ...(await templates()).statementSent({
          providerName: dest.full_name,
          total: round2(valeurs.total_ht),
          lines: ids.length,
          label: cycle.label,
          deadline: limite,
          paymentDate: cycle.paymentDate,
          salaried: false,
          facturePrete,
        }),
        template: 'statement_sent',
        entityType: 'invoice',
        entityId: bordereau.id,
        providerId,
      })
    }
  }

  return { bordereaux, salaries, promues: promues?.length ?? 0, montant: round2(montant), reportes: reportes.size }
}

/**
 * Rattrapage des prestations validées après l'envoi du bordereau.
 *
 * Une ligne validée le 6 pour une prestation du 1er du mois précédent ne
 * trouvait aucun bordereau : l'envoi du 1er était passé, et la page
 * Facturation n'ouvre la facture que d'un bordereau (Chani Bursztyn, octobre
 * 2026 : « Aucune facture », impossible de déposer ni de rattacher la sienne).
 * Chaque jour qui suit l'envoi, s'il reste de telles lignes, on les rattache au
 * bordereau du mois concerné, avec deux jours pour facturer à partir d'aujourd'hui.
 * Les bordereaux déjà facturés ne sont pas rouverts : leurs lignes en retard
 * rejoignent le bordereau suivant.
 *
 * Retourne null quand il n'y avait rien à rattraper.
 */
export async function rattraperBordereaux(cycle: BillingCycle, today: string): Promise<EnvoiBordereaux | null> {
  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { count } = await db
    .from('inv_missions')
    .select('id', { count: 'exact', head: true })
    .eq('brand', ecole)
    .in('status', ['approved', 'manager_approved'])
    .is('invoice_id', null)
    .is('statement_id', null)
    .is('payroll_batch_id', null)
    .lte('start_date', cycle.periodEnd)
    .or(`bordereau_mois.is.null,bordereau_mois.lte.${cycle.month}`)
  if (!count) return null
  return envoyerBordereaux(cycle, null, { deadline: addDays(today, INVOICE_DAYS - 1) })
}
