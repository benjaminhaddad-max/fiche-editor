'use server'

import { revalidatePath } from 'next/cache'
import { requireRole } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { deliver } from '@/lib/email/notify'
import { templates } from '@/lib/email/templates'
import { activeBrand, activeBrandId } from '@/lib/brand/actif'
import { rafraichirPaiements, syncInvoiceToPennylane } from '@/lib/invoice/pennylane'
import { isPennylaneConfigured, setSupplierInvoicePaymentStatus } from '@/lib/pennylane/client'
import { enregistrerFactureDiverse } from '@/lib/invoice/misc'
import { facturesAVerifier, rattacherLignesDeLEcart } from '@/lib/invoice/ecart-db'
import { MOTIF_ECART_BLOQUE } from '@/lib/invoice/ecart'
import { cycleForDate, todayParis } from '@/lib/cycle'
import { relancerDeclarations } from '@/lib/relances'
import { createServiceClient } from '@/lib/supabase/service'

const ids = (fd: FormData) => fd.getAll('invoice_id').map(String).filter(Boolean)

function rafraichir() {
  // La liste a déménagé dans Rémunérations quand les onglets ont fusionné,
  // mais on ne rafraîchissait toujours que l'ancienne adresse : on marquait
  // une facture payée et elle restait là, jusqu'à ce qu'on recharge à la
  // main. « layout » couvre la liste et chaque page de facture.
  revalidatePath('/remunerations', 'layout')
  revalidatePath('/admin/factures', 'layout')
}

export interface LotResultat {
  ok: number
  erreurs: { numero: string; message: string }[]
}

/**
 * Envoie une sélection en comptabilité, une par une (le débit est limité).
 *
 * « Valider » était un bouton à part, qui ne faisait que poser un drapeau :
 * rien ne quittait la plateforme, rien n'était bloqué sans lui, et personne
 * ne comprenait ce qu'il apportait — à juste titre. Vérifier une facture et
 * l'envoyer au comptable, c'est le même geste : on ne l'envoie pas sans
 * l'avoir regardée. Le drapeau se pose donc tout seul, au moment de l'envoi.
 */
export async function envoyerPennylane(_prev: LotResultat | null, fd: FormData): Promise<LotResultat> {
  const user = await requireRole('admin')
  const db = createServiceClient()
  const out: LotResultat = { ok: 0, erreurs: [] }
  // Une facture « À vérifier » (écart de montant non validé) ne part pas.
  const demandees = ids(fd)
  const bloquees = await facturesAVerifier(demandees)
  const liste = demandees.filter((id) => !bloquees.has(id))
  if (bloquees.size) {
    const { data: numeros } = await db.from('inv_invoices').select('number').in('id', [...bloquees])
    for (const n of (numeros ?? []) as { number: string }[]) out.erreurs.push({ numero: n.number, message: MOTIF_ECART_BLOQUE })
  }
  if (liste.length) {
    await db
      .from('inv_invoices')
      .update({ status: 'validated', validated_at: new Date().toISOString(), validated_by: user.id })
      .in('id', liste)
      .eq('status', 'sent')
  }
  // Sans comptabilité, vérifier la facture est tout le geste : il n'y a nulle
  // part où l'envoyer, elle attend son virement.
  if (!(await activeBrand()).comptabilite) {
    for (const id of liste) await logAudit(null, { actorId: user.id, entityType: 'invoice', entityId: id, action: 'validate' })
    out.ok = liste.length
    rafraichir()
    return out
  }
  for (const id of liste) {
    const r = await syncInvoiceToPennylane(id)
    await logAudit(null, {
      actorId: user.id,
      entityType: 'invoice',
      entityId: id,
      action: r.ok ? 'pennylane_sync' : 'pennylane_sync_failed',
      payload: r.ok ? { pennylane_invoice_id: r.pennylaneInvoiceId } : { error: r.error },
    })
    // Un envoi, c'est un dépôt de PDF puis une création de facture : à
    // trente-sept d'affilée, on dépasse le débit autorisé quoi qu'il arrive.
    await new Promise((res) => setTimeout(res, 350))
    if (r.ok) out.ok++
    else {
      const { data } = await db.from('inv_invoices').select('number').eq('id', id).maybeSingle()
      out.erreurs.push({ numero: data?.number ?? id, message: r.error ?? 'erreur inconnue' })
    }
  }
  rafraichir()
  return out
}

export async function marquerPayees(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  // Une facture « À vérifier » (écart de montant non validé) ne passe pas à payée.
  const bloquees = await facturesAVerifier(ids(fd))
  const liste = ids(fd).filter((id) => !bloquees.has(id))
  if (!liste.length) return
  const db = createServiceClient()
  const { data: majs } = await db
    .from('inv_invoices')
    .update({ status: 'paid', paid_at: new Date().toISOString() })
    .in('id', liste)
    .in('status', ['sent', 'validated'])
    .select('id, pennylane_invoice_id')

  // La comptabilité doit l'apprendre aussi, sinon elle réclame encore. Un
  // refus de Pennylane ne défait pas ce qui est juste de notre côté : la
  // facture reste payée ici, et le prochain « actualiser » retentera.
  for (const m of (majs ?? []) as { id: string; pennylane_invoice_id: number | null }[]) {
    if (!m.pennylane_invoice_id || !(await isPennylaneConfigured())) continue
    try {
      await setSupplierInvoicePaymentStatus(Number(m.pennylane_invoice_id), 'paid')
    } catch (err) {
      console.error('[pennylane:payment_status]', m.id, err)
    }
  }

  for (const id of liste) await logAudit(null, { actorId: user.id, entityType: 'invoice', entityId: id, action: 'mark_paid' })
  rafraichir()
}

/**
 * Lever l'écart entre le montant facturé et le montant prévu.
 *
 * Seul un administrateur le peut, avec un motif écrit (obligatoire) : la
 * validation est tracée dans la facture et dans le journal. Elle ne vaut que
 * pour le document contrôlé : un nouveau PDF redéclenche le contrôle.
 */
export async function validerEcart(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('invoice_id') ?? '')
  const motif = String(fd.get('motif') ?? '').trim()
  if (!id || motif.length < 5) return
  const db = createServiceClient()
  const { data: avant } = await db.from('inv_invoices').select('ai_check, subtotal_ht').eq('id', id).maybeSingle()
  const { data: maj } = await db
    .from('inv_invoices')
    .update({ ecart_valide_at: new Date().toISOString(), ecart_valide_by: user.id, ecart_motif: motif })
    .eq('id', id)
    .is('ecart_valide_at', null)
    .select('id')
  if (maj?.length) {
    // Facturé plus que prévu : les prestations qui expliquent l'écart sont
    // rattachées à cette facture, sinon le bordereau suivant les repaierait.
    const rattachees = await rattacherLignesDeLEcart(id)
    await logAudit(null, {
      actorId: user.id,
      entityType: 'invoice',
      entityId: id,
      action: 'validate_ecart',
      payload: { motif, controle: avant?.ai_check ?? null, attendu: avant?.subtotal_ht ?? null, rattachees },
    })
  }
  rafraichir()
}

/**
 * Marquer réglée une facture qui n'est jamais passée par la plateforme.
 *
 * Loyer, abonnements, société de portage : elles n'ont pas de ligne ici,
 * seulement un identifiant en comptabilité. On écrit donc directement
 * là-bas. L'argent, lui, part toujours de la banque.
 */
export async function reglerHorsPlateforme(fd: FormData): Promise<void> {
  await requireRole('admin')
  const id = Number(fd.get('pennylane_id') ?? 0)
  if (!id || !(await isPennylaneConfigured())) return
  const statut = fd.get('statut') === 'to_be_paid' ? 'to_be_paid' : 'paid'
  try {
    await setSupplierInvoicePaymentStatus(id, statut)
  } catch (err) {
    console.error('[pennylane:payment_status:hors-plateforme]', id, err)
  }
  rafraichir()
}

/**
 * Renvoie au prestataire une facture qu'il a déposée : incomplète, mauvais
 * montant, mentions manquantes. Il en dépose une nouvelle, qui repart seule.
 */
export async function demanderNouvelleFacture(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('invoice_id') ?? '')
  const motif = String(fd.get('motif') ?? '').trim()
  if (!id || motif.length < 3) return

  const db = createServiceClient()
  const { data: f } = await db
    .from('inv_invoices')
    .update({ status: 'issued', sent_at: null, validated_at: null, validated_by: null })
    .eq('id', id)
    .eq('kind', 'platform')
    .eq('pdf_source', 'uploaded')
    .in('status', ['sent', 'validated'])
    .select('id, number, provider_id, provider:inv_providers(user:inv_users!inv_providers_user_id_fkey(id, email, full_name))')
    .maybeSingle()
  if (!f) return

  const dest = (f as unknown as { provider: { user: { id: string; email: string; full_name: string } | null } | null }).provider?.user
  if (dest) {
    // Le motif part dans la messagerie : la réponse du prestataire y restera attachée.
    const { data: fil } = await db
      .from('inv_threads')
      .insert({
        provider_id: f.provider_id,
        manager_id: user.id,
        subject: `Facture ${f.number} à refaire`,
        created_by: user.id,
        invoice_id: f.id,
      })
      .select('id')
      .single()
    if (fil) {
      await db.from('inv_messages').insert({
        thread_id: fil.id,
        author_id: user.id,
        body: `${motif}\n\nDéposez la facture corrigée depuis Facturation › ${f.number} : elle repartira automatiquement.`,
      })
      await deliver({
        to: { email: dest.email, name: dest.full_name },
        ...(await templates()).messageReceived({
          recipientName: dest.full_name,
          authorName: user.full_name,
          subject: `Facture ${f.number} à refaire`,
          excerpt: motif,
          href: `/factures/${f.id}`,
        }),
        template: 'invoice_redo',
        entityType: 'invoice',
        entityId: f.id,
        providerId: f.provider_id,
      })
    }
  }
  await logAudit(null, { actorId: user.id, entityType: 'invoice', entityId: id, action: 'facture_a_refaire', payload: { motif } })
  rafraichir()
}

export interface DepotDiversResult {
  error?: string
  success?: string
}

/** Dépôt manuel d'une ou plusieurs factures diverses. */
export async function deposerFacturesDiverses(_prev: DepotDiversResult, fd: FormData): Promise<DepotDiversResult> {
  // Les managers déposent aussi : ce sont eux qui reçoivent les factures.
  const user = await requireRole('manager', 'admin')
  const fichiers = fd.getAll('files').filter((f): f is File => f instanceof File && f.size > 0)
  const categoryId = String(fd.get('category_id') ?? '') || null
  // « Pour le compte de » : réservé aux admins (factures des commerciaux et closers).
  const providerId = user.role === 'admin' ? String(fd.get('provider_id') ?? '') || null : null
  if (!fichiers.length) return { error: 'Choisissez au moins un PDF.' }
  if (fichiers.length > 10) return { error: '10 factures au plus par dépôt.' }

  const faites: string[] = []
  const ratees: string[] = []
  for (const f of fichiers) {
    if (!f.name.toLowerCase().endsWith('.pdf') && f.type !== 'application/pdf') {
      ratees.push(`${f.name} : ce n’est pas un PDF`)
      continue
    }
    const r = await enregistrerFactureDiverse({
      pdf: Buffer.from(await f.arrayBuffer()),
      filename: f.name,
      submittedBy: user.id,
      channel: 'upload',
      categoryId,
      providerId,
    })
    if (r.ok) {
      faites.push(`${r.fournisseur} ${r.numero}${r.fournisseurCree ? ' (fournisseur créé)' : ''}`)
      await logAudit(null, { actorId: user.id, entityType: 'invoice', entityId: r.invoiceId!, action: 'facture_diverse_deposee', payload: providerId ? { pour_le_compte_de: providerId } : undefined })
    } else ratees.push(`${f.name} : ${r.error}`)
  }
  rafraichir()
  revalidatePath('/factures-diverses')
  return {
    success: faites.length ? `Enregistrée${faites.length > 1 ? 's' : ''} dans les validées : ${faites.join(' · ')}` : undefined,
    error: ratees.length ? ratees.join(' · ') : undefined,
  }
}

/** Relit l'état de paiement dans Pennylane et met les factures à jour. */
export async function actualiserPaiements(): Promise<void> {
  const user = await requireRole('admin')
  const r = await rafraichirPaiements()
  await logAudit(null, {
    actorId: user.id,
    entityType: 'invoice',
    entityId: user.id,
    action: 'paiements_actualises',
    payload: {
      verifiees: r.verifiees,
      payees: r.payees.length,
      rapprochees: r.rapprochees.length,
      erreurs: r.erreurs.slice(0, 5),
    },
  })
  rafraichir()
}

/**
 * Rattache à un manager une facture arrivée d'une adresse inconnue.
 *
 * Tant que personne n'est désigné, la facture reste dans la pile à valider
 * et n'entre pas en compta : c'est ce geste qui l'y fait entrer.
 */
export async function rattacherExpediteur(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('invoice_id') ?? '')
  const managerId = String(fd.get('manager_id') ?? '')
  if (!id || !managerId) return

  const db = createServiceClient()

  // Rattachement à un groupe d'échéancier (preneurs de notes sans compte) :
  // le fournisseur rejoint le groupe, ses prochaines factures y arrivent seules.
  if (managerId.startsWith('groupe:')) {
    const groupeId = managerId.slice('groupe:'.length)
    const { data: groupe } = await db
      .from('inv_echeancier_groupes')
      .select('id, name')
      .eq('id', groupeId)
      .eq('brand', await activeBrandId())
      .maybeSingle()
    if (!groupe) return
    const now = new Date().toISOString()
    const { data: facture } = await db
      .from('inv_invoices')
      .update({ submitted_by: user.id, validated_by: user.id, validated_at: now, status: 'validated', inbound_match: 'groupe' })
      .eq('id', id)
      .is('submitted_by', null)
      .select('id, provider_id, inbound_from')
      .maybeSingle()
    if (!facture) return
    await db
      .from('inv_providers')
      .update({ echeancier_groupe_id: groupe.id })
      .eq('id', facture.provider_id)
      .eq('brand', await activeBrandId())
    await logAudit(null, {
      actorId: user.id,
      entityType: 'invoice',
      entityId: id,
      action: 'facture_rattachee',
      payload: { groupe: groupe.name, expediteur: facture.inbound_from },
    })
    revalidatePath('/remunerations')
    revalidatePath('/admin/echeanciers')
    return
  }

  const { data: encadrant } = await db
    .from('inv_users')
    .select('id')
    .eq('id', managerId)
    .in('role', ['manager', 'admin'])
    .eq('is_active', true)
    .maybeSingle()
  if (!encadrant) return

  const now = new Date().toISOString()
  const { data: facture } = await db
    .from('inv_invoices')
    .update({
      submitted_by: managerId,
      validated_by: user.id,
      validated_at: now,
      status: 'validated',
      inbound_match: 'manuel',
    })
    .eq('id', id)
    .is('submitted_by', null)
    .select('id, number, inbound_from')
    .maybeSingle()
  if (!facture) return

  await logAudit(null, {
    actorId: user.id,
    entityType: 'invoice',
    entityId: id,
    action: 'facture_rattachee',
    payload: { manager_id: managerId, expediteur: facture.inbound_from },
  })
  revalidatePath('/remunerations')
}

/**
 * Régime d'une facture remontée (déposée ou reçue par email) : AE ou DA.
 *
 * Les preneurs de notes sont payés en droits d'auteur (Nolwenn, 30/11/2026) :
 * la lecture du PDF ne sait pas le deviner, l'admin l'indique ici. Le statut
 * va sur la fiche du fournisseur (ses prochaines factures suivent), le modèle
 * DA est figé sur la note. Rien ne se fait sur une facture payée.
 */
export interface RegimeResultat {
  ok?: boolean
  error?: string
}

export async function definirRegimeFacture(fd: FormData): Promise<RegimeResultat> {
  const user = await requireRole('admin')
  const id = String(fd.get('invoice_id') ?? '')
  const regime = String(fd.get('regime') ?? '')
  const modele = String(fd.get('da_model') ?? '2')
  if (!id || !['ae', 'da'].includes(regime) || !['2', '3', '4'].includes(modele)) {
    return { error: 'Choix invalide.' }
  }

  const db = createServiceClient()
  const brand = await activeBrandId()
  const { data: facture } = await db
    .from('inv_invoices')
    .select('id, provider_id, kind, status')
    .eq('id', id)
    .eq('brand', brand)
    .maybeSingle()
  if (!facture) return { error: 'Facture introuvable.' }
  if (facture.kind !== 'misc') return { error: 'Seule une facture remontée se règle ici.' }
  if (facture.status === 'paid') return { error: 'Facture payée : le régime ne se change plus.' }

  const employment = regime === 'da' ? 'droits_auteur' : 'independant'
  const { error: e1 } = await db
    .from('inv_providers')
    .update({ employment_type: employment })
    .eq('id', facture.provider_id)
    .eq('brand', brand)
  if (e1) return { error: `Fiche fournisseur non mise à jour : ${e1.message}` }
  const { error: e2 } = await db
    .from('inv_invoices')
    .update({ da_model: regime === 'da' ? modele : null })
    .eq('id', id)
  if (e2) return { error: `Facture non mise à jour : ${e2.message}` }
  await logAudit(null, {
    actorId: user.id,
    entityType: 'invoice',
    entityId: id,
    action: 'regime_facture',
    payload: { regime, da_model: regime === 'da' ? modele : null },
  })
  // Pas de revalidatePath ici : la page se recharge côté client (RegimeForm),
  // les pages concernées sont dynamiques et relisent la base à chaque visite.
  return { ok: true }
}

export interface RelanceResultat {
  message?: string
  error?: string
}

/**
 * Envoie la relance du mois, tout de suite, sans attendre le travail
 * automatique. Chacun reçoit le message qui le concerne : un lien d'entrée
 * pour qui n'est jamais venu, la date limite pour qui doit encore déclarer,
 * la date de réception des factures pour les managers.
 */
export async function relancerMaintenant(): Promise<RelanceResultat> {
  const user = await requireRole('manager', 'admin')
  const cycle = cycleForDate(todayParis())

  try {
    // Un manager ne relance que ses prestataires ; l'administration relance
    // tout le monde, managers compris.
    const r = await relancerDeclarations(cycle, user.id, user.role === 'manager' ? user.id : undefined)
    const morceaux = [
      r.rappeles && `${r.rappeles} rappel(s) de déclaration`,
      r.invites && `${r.invites} invitation(s) envoyée(s)`,
      r.managers && `${r.managers} manager(s) prévenu(s) pour les factures`,
      r.fiches && `${r.fiches} fiche(s) incomplète(s) relancée(s)`,
      r.ignores && `${r.ignores} personne(s) ayant déjà déclaré, laissées tranquilles`,
    ].filter(Boolean)
    // Une adresse morte se signale à part : ce n'est pas un échec d'envoi,
    // c'est une adresse à corriger. La relancer produirait une ligne
    // « envoyé » de plus et toujours aucun message reçu.
    const soucis = [
      r.echecs.length ? `Non remis : ${r.echecs.join(', ')}` : '',
      r.injoignables.length
        ? `Adresse à corriger, aucun message ne leur arrive : ${r.injoignables.join(' · ')}`
        : '',
    ].filter(Boolean)
    return {
      message: morceaux.length ? `Relance partie : ${morceaux.join(', ')}.` : 'Personne à relancer.',
      error: soucis.length ? soucis.join(' — ') : undefined,
    }
  } catch (err) {
    return { error: `Relance impossible : ${(err as Error).message}` }
  }
}
