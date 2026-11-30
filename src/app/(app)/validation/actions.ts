'use server'

import { revalidatePath } from 'next/cache'
import { guideNom, guidePdf } from '@/lib/guides/pdf'
import { trouverOuCreerMembre, trouverOuCreerPrestataire } from '@/lib/personnes'
import { EMPLOYMENTS, isSalaried, type Employment } from '@/lib/types'
import { templates } from '@/lib/email/templates'
import { deliver, sendInvitation } from '@/lib/email/notify'
import { activeCycle, cycleForDate, todayParis } from '@/lib/cycle'
import { moisEcheancierLigne, versementCeMois, type QuiEcheancier } from '@/lib/echeancier'
import { requireRole } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { notifyMissionRejected, notifyReadyToInvoice } from '@/lib/email/notify'
import { createServerSupabase } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { managerCanEdit } from '@/lib/cycle'
import { formatDateLong, money, round2 } from '@/lib/format'
import { activeBrandId } from '@/lib/brand/actif'
import { montantVerse, tauxAbattement } from '@/lib/abattement'
import type { Pole } from '@/lib/types'

/**
 * Valide une prestation.
 *  - manager : submitted -> manager_approved
 *  - admin           : submitted | manager_approved -> approved
 *
 * L'admin qui valide une prestation encore au stade "manager" coche
 * les deux etapes d'un coup : c'est le raccourci assume pour les missions
 * qu'il a lui-meme commandees.
 */
export async function approveMission(formData: FormData): Promise<void> {
  const ids = formData.getAll('mission_id').map(String).filter(Boolean)
  await approveMissions(ids)
  revalidatePath('/validation')
  revalidatePath('/admin')
  revalidatePath('/admin/prestations')
}

/**
 * Valide une ou plusieurs prestations.
 *
 * Le mail « vos prestations sont validées » n'est envoyé qu'UNE fois par
 * prestataire à la fin, même si dix de ses lignes sont validées d'un coup :
 * dix mails identiques en dix secondes seraient pris pour du spam.
 */
async function approveMissions(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const user = await requireRole('manager', 'admin')
  const supabase = await createServerSupabase()
  const now = new Date().toISOString()
  const prestatairesAPrevenir = new Set<string>()

  for (const id of ids) {
    await approveOne(id, user, supabase, now, prestatairesAPrevenir)
  }

  for (const providerId of prestatairesAPrevenir) {
    await notifyReadyToInvoice(providerId)
  }
}

async function approveOne(
  id: string,
  user: { id: string; role: string },
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  now: string,
  aPrevenir: Set<string>
): Promise<void> {

  if (user.role === 'manager') {
    const { error } = await supabase
      .from('inv_missions')
      .update({
        status: 'manager_approved',
        manager_approved_at: now,
        manager_approved_by: user.id,
        rejection_reason: null,
        rejected_at: null,
        rejected_by: null,
      })
      .eq('id', id)
      .eq('manager_id', user.id)
      .eq('status', 'submitted')

    if (error) {
      console.error('[approveMission:manager]', error.message)
      return
    }
    await logAudit(supabase, {
      actorId: user.id,
      entityType: 'mission',
      entityId: id,
      action: 'manager_approve',
    })
    return
  } else {
    const { data: mission } = await supabase
      .from('inv_missions')
      .select('status, manager_approved_at, provider_id')
      .eq('id', id)
      .maybeSingle()

    if (!mission || !['submitted', 'manager_approved'].includes(mission.status)) return

    const patch: Record<string, unknown> = {
      status: 'approved',
      admin_approved_at: now,
      admin_approved_by: user.id,
      rejection_reason: null,
      rejected_at: null,
      rejected_by: null,
    }
    // Raccourci admin : on renseigne aussi l'etape manager si elle
    // n'a jamais eu lieu, pour garder une piste d'audit complete.
    if (!mission.manager_approved_at) {
      patch.manager_approved_at = now
      patch.manager_approved_by = user.id
    }

    const { error } = await supabase.from('inv_missions').update(patch).eq('id', id)

    if (error) {
      console.error('[approveMission:admin]', error.message)
      return
    }
    await logAudit(supabase, {
      actorId: user.id,
      entityType: 'mission',
      entityId: id,
      action: 'admin_approve',
      payload: { shortcut: mission.status === 'submitted' },
    })

    // La prestation devient facturable : le prestataire doit le savoir,
    // mais on regroupe l'envoi en fin de lot.
    aPrevenir.add(mission.provider_id)
  }
}

/** Refuse une prestation. Le motif est obligatoire : le prestataire doit
 *  savoir quoi corriger avant de la renvoyer. */
export async function rejectMission(formData: FormData): Promise<void> {
  const user = await requireRole('manager', 'admin')
  const id = String(formData.get('mission_id') ?? '')
  const reason = String(formData.get('rejection_reason') ?? '').trim()
  if (!id || reason.length < 3) return

  const supabase = await createServerSupabase()
  let query = supabase
    .from('inv_missions')
    .update({
      status: 'rejected',
      rejected_at: new Date().toISOString(),
      rejected_by: user.id,
      rejection_reason: reason,
    })
    .eq('id', id)

  if (user.role === 'manager') {
    query = query.eq('manager_id', user.id).eq('status', 'submitted')
  } else {
    query = query.in('status', ['submitted', 'manager_approved'])
  }

  const { error } = await query
  if (error) {
    console.error('[rejectMission]', error.message)
    return
  }

  await logAudit(supabase, {
    actorId: user.id,
    entityType: 'mission',
    entityId: id,
    action: 'reject',
    payload: { reason },
  })

  await notifyMissionRejected(id)

  revalidatePath('/validation')
  revalidatePath('/admin')
}

/**
 * Corrige une prestation pendant la vérification : libellé, quantité, prix.
 * Le manager ne touche qu'à ses propres lignes et jusqu'à la fin du mois ;
 * l'administrateur, à tout ce qui n'est pas encore facturé.
 */
export async function corrigerMission(formData: FormData): Promise<CorrectionResultat> {
  const user = await requireRole('manager', 'admin')
  const id = String(formData.get('mission_id') ?? '')
  const detail = String(formData.get('detail') ?? '').trim()
  const quantity = Number(formData.get('quantity'))
  const unit = Number(formData.get('unit_amount_ht'))
  const nouveauManager = String(formData.get('manager_id') ?? '').trim()
  const debutSaisi = String(formData.get('start_date') ?? '').trim()
  const finSaisie = String(formData.get('end_date') ?? '').trim()
  if (!id || detail.length < 3 || !(quantity > 0) || !(unit >= 0)) {
    return { error: 'Corrigez la désignation, la quantité et le montant avant d’enregistrer.' }
  }
  const JOUR = /^\d{4}-\d{2}-\d{2}$/
  if (debutSaisi && !JOUR.test(debutSaisi)) return { error: 'La date de début n’est pas une date.' }
  if (finSaisie && !JOUR.test(finSaisie)) return { error: 'La date de fin n’est pas une date.' }
  if (debutSaisi && finSaisie && finSaisie < debutSaisi) {
    return { error: 'La fin de la période tombe avant son début.' }
  }

  const db = createServiceClient()
  const { data: m } = await db
    .from('inv_missions')
    .select('id, manager_id, status, start_date, end_date, detail, quantity, unit_amount_ht, total_ht, abatement_rate, invoice_id, statement_id')
    .eq('id', id)
    .maybeSingle()
  if (!m) return { error: 'Prestation introuvable.' }
  if (m.invoice_id) return { error: 'Cette prestation est déjà facturée : elle ne se corrige plus.' }
  if (!['submitted', 'manager_approved', 'approved'].includes(m.status)) {
    return { error: 'Cette prestation n’est plus au stade de la vérification.' }
  }
  if (user.role === 'manager' && m.manager_id !== user.id) {
    return { error: 'Cette prestation ne vous est pas rattachée.' }
  }

  // Réattribuer, c'est envoyer la ligne se faire vérifier ailleurs : on ne
  // la confie qu'à quelqu'un qui encadre vraiment, et encore en poste.
  let managerId = m.manager_id
  let reattribue = false
  if (nouveauManager && nouveauManager !== m.manager_id) {
    const { data: cible } = await db
      .from('inv_users')
      .select('id, full_name')
      .eq('id', nouveauManager)
      .in('role', ['manager', 'admin'])
      .eq('is_active', true)
      .maybeSingle()
    if (!cible) return { error: 'Cette personne n’encadre pas, ou n’est plus en poste.' }
    managerId = cible.id
    reattribue = true
  }

  // Le mois clos protège les montants, pas l'aiguillage. Une ligne tombée
  // chez la mauvaise personne doit pouvoir partir chez la bonne, sinon elle
  // reste bloquée chez quelqu'un qui ne peut plus rien en faire — c'est
  // exactement ce qui arrivait aux prestations d'août.
  const fenetreOuverte = user.role === 'admin' || managerCanEdit(m.start_date)
  const montantChange =
    detail !== m.detail ||
    quantity !== Number(m.quantity) ||
    unit !== Number(m.unit_amount_ht)
  if (!fenetreOuverte && montantChange) {
    const c = cycleForDate(m.start_date)
    return {
      error: `${c.label} est clos depuis le ${formatDateLong(c.reviewEnd)} : le montant ne se corrige plus, seul l’administrateur peut le reprendre.${reattribue ? ' Le changement de manager, lui, a été refusé avec le reste — réessayez sans toucher au montant.' : ''}`,
    }
  }

  // La période se corrige aussi : une prestation saisie à la mauvaise date
  // partait sur le mauvais bordereau, et la seule issue était de la refuser
  // pour la faire ressaisir. Mais changer la date, c'est changer de mois,
  // donc de bordereau : un manager ne peut la déplacer qu'entre deux mois
  // qu'il peut encore reprendre — ni sortir une ligne d'un mois déjà parti,
  // ni en faire entrer une dans un mois clos.
  const debut = debutSaisi || m.start_date
  const fin = finSaisie || null
  if (fin && fin < debut) return { error: 'La fin de la période tombe avant son début.' }
  const datesChangent = debut !== m.start_date || fin !== (m.end_date ?? null)
  // Un bordereau est un document déjà envoyé, qui dit ce que ce mois-là
  // doit : en déplacer une ligne après coup le rendrait faux chez le
  // prestataire comme chez nous.
  if (datesChangent && m.statement_id) {
    return {
      error: 'Cette prestation figure déjà sur un bordereau envoyé : sa date ne se déplace plus. Refusez-la pour qu’elle soit ressaisie à la bonne date.',
    }
  }
  if (datesChangent && user.role !== 'admin') {
    const ferme = [m.start_date, debut].find((d) => !managerCanEdit(d))
    if (ferme) {
      const c = cycleForDate(ferme)
      return {
        error: `${c.label} est clos depuis le ${formatDateLong(c.reviewEnd)} : la date ne se déplace plus ni vers ce mois ni depuis lui. Seul l’administrateur peut le faire.`,
      }
    }
  }

  // On recalcule avec le taux figé sur la ligne : corriger un montant ne
  // doit pas faire réapparaître l'abattement, ni le faire disparaître.
  const total = round2(quantity * unit * (1 - Number(m.abatement_rate ?? 0) / 100))
  const { error: err } = await db
    .from('inv_missions')
    .update({
      detail,
      quantity,
      unit_amount_ht: unit,
      total_ht: total,
      manager_id: managerId,
      start_date: debut,
      end_date: fin,
    })
    .eq('id', id)
  if (err) return { error: `Enregistrement impossible : ${err.message}` }

  await logAudit(null, {
    actorId: user.id,
    entityType: 'mission',
    entityId: id,
    action: 'correction',
    payload: {
      avant: { detail: m.detail, quantity: Number(m.quantity), unit_amount_ht: Number(m.unit_amount_ht), total_ht: Number(m.total_ht), manager_id: m.manager_id, start_date: m.start_date, end_date: m.end_date ?? null },
      apres: { detail, quantity, unit_amount_ht: unit, total_ht: total, manager_id: managerId, start_date: debut, end_date: fin },
    },
  })

  revalidatePath('/validation')
  // Changer de mois fait disparaître la ligne de la vue en cours : on le dit,
  // sinon la correction a l'air d'avoir effacé la prestation.
  const changeDeMois = debut.slice(0, 7) !== m.start_date.slice(0, 7)
  return {
    message: reattribue
      ? 'Correction enregistrée. La prestation part chez le manager choisi : elle disparaît de votre liste.'
      : changeDeMois
        ? `Correction enregistrée. La prestation compte désormais sur ${cycleForDate(debut).label} : elle part sur le bordereau de ce mois-là.`
        : 'Correction enregistrée.',
  }
}

export interface CorrectionResultat {
  message?: string
  error?: string
}

export interface AjoutResultat {
  message?: string
  error?: string
}

/**
 * Ajoute un prestataire, depuis l'écran d'un manager.
 *
 * Deux champs suffisent : un nom, une adresse. Le reste — SIRET, adresse
 * postale, IBAN — c'est la personne qui le remplira, elle seule le connaît.
 * L'accès et le calendrier du mois partent dans la foulée si on le demande.
 */
export async function ajouterPrestataire(
  _prev: AjoutResultat | null,
  fd: FormData
): Promise<AjoutResultat> {
  const user = await requireRole('manager', 'admin')
  const nom = String(fd.get('nom') ?? '').trim()
  const email = String(fd.get('email') ?? '').trim().toLowerCase()
  const telephone = String(fd.get('telephone') ?? '').trim() || null
  const prevenir = fd.get('prevenir') === '1'
  // Seule l'administration ouvre des comptes d'équipe ; un manager ne
  // recrute pas ses pairs. Toute autre valeur retombe sur prestataire.
  // L'ajout rapide propose le rôle et, pour un intervenant, son statut —
  // « prestataire:droits_auteur ». Les deux voyagent dans le même choix :
  // un seul menu à lire, et les mêmes possibilités que le formulaire complet.
  const [demande, statutChoisi] = String(fd.get('role') ?? 'prestataire').split(':')
  const role =
    user.role === 'admin' && (demande === 'manager' || demande === 'admin') ? demande : 'prestataire'

  if (nom.length < 3) return { error: 'Indiquez le nom et le prénom.' }
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return { error: 'Cette adresse email n’est pas valide.' }

  const db = createServiceClient()

  if (role !== 'prestataire') {
    const membre = await trouverOuCreerMembre(db, { nom, email, telephone, role })
    if ('error' in membre) return { error: membre.error }
    if (prevenir) await sendInvitation(membre.userId, user.id)
    await logAudit(null, {
      actorId: user.id,
      entityType: 'user',
      entityId: membre.userId,
      action: membre.cree ? 'membre_ajoute' : 'membre_retrouve',
      payload: { email, role, prevenir },
    })
    revalidatePath('/admin/equipe')
    return {
      message: membre.cree
        ? `${nom} est ajouté${role === 'admin' ? ' en administration' : ' comme manager'}${prevenir ? ' et a reçu son accès' : ''}.`
        : `${nom} avait déjà un compte d'équipe${prevenir ? ', son accès vient de lui être renvoyé' : ''}.`,
    }
  }
  // Le statut d'emploi vient de l'onglet depuis lequel on ajoute : sur
  // « Vacataires et alternants », on n'ajoute pas un indépendant.
  const statut = statutChoisi ?? String(fd.get('employment_type') ?? '')
  const employment = (EMPLOYMENTS as string[]).includes(statut) ? (statut as Employment) : undefined
  const trouve = await trouverOuCreerPrestataire(db, { nom, email, telephone, employment })
  if ('error' in trouve) return { error: trouve.error }

  // Le manager qui l'ajoute devient son interlocuteur par défaut.
  if (trouve.cree) {
    await db.from('inv_providers').update({ default_manager_id: user.id }).eq('id', trouve.providerId)
  }

  if (prevenir) {
    const envoye = await sendInvitation(trouve.userId, user.id)
    if (envoye) {
      const cycle = cycleForDate(todayParis())
      // Le mode d'emploi doit être le sien. Tout le monde recevait celui de
      // l'indépendant — « créez votre auto-entreprise, voici comment
      // facturer » — y compris les gens sous contrat, qui ne facturent rien.
      // Sarah Quero a passé deux jours à chercher son SIRET avant de
      // demander si elle devait créer une auto-entreprise.
      const pour = isSalaried(employment) ? 'salarie' : 'prestataire'
      await deliver({
        to: { email, name: nom },
        ...(await templates()).monthCalendar({ name: nom, public: pour, cycle }),
        template: 'month_calendar',
        attachments: [{ name: await guideNom(pour), content: (await guidePdf(pour, cycle)).toString('base64') }],
        entityType: 'user',
        entityId: trouve.userId,
      })
    }
  }

  await logAudit(null, {
    actorId: user.id,
    entityType: 'provider',
    entityId: trouve.providerId,
    action: trouve.cree ? 'prestataire_ajoute' : 'prestataire_retrouve',
    payload: { email, prevenir },
  })
  revalidatePath('/validation')

  return {
    message: trouve.cree
      ? `${nom} est ajouté${prevenir ? ' et a reçu son accès ainsi que le calendrier du mois' : ''}.`
      : `${nom} était déjà sur la plateforme${prevenir ? ', son accès vient de lui être renvoyé' : ''}.`,
  }
}

export interface RelanceVerification {
  message?: string
  error?: string
}

/**
 * « Il vous reste tant de jours pour valider. »
 *
 * Le même rappel que celui du premier jour de vérification, mais déclenché
 * à la main. La tâche automatique ne le poste qu'une fois : passé ce jour,
 * l'administration n'avait plus aucun moyen de réveiller un manager en
 * retard, sinon lui écrire un à un.
 *
 * Seuls les managers qui ont réellement des lignes en attente sont écrits :
 * relancer quelqu'un qui a fini est le meilleur moyen qu'il cesse de lire
 * ces messages.
 */
export async function relancerVerification(): Promise<RelanceVerification> {
  const user = await requireRole('admin')
  const cycle = cycleForDate(todayParis())
  const db = createServiceClient()

  const { data: enAttente } = await db
    .from('inv_missions')
    .select('manager_id, total_ht')
    .eq('brand', (await activeBrandId()))
    .eq('status', 'submitted')
    .lte('start_date', cycle.periodEnd)

  const parManager = new Map<string, { n: number; total: number }>()
  for (const m of enAttente ?? []) {
    const c = parManager.get(m.manager_id as string) ?? { n: 0, total: 0 }
    parManager.set(m.manager_id as string, { n: c.n + 1, total: c.total + Number(m.total_ht) })
  }
  if (parManager.size === 0) return { message: 'Rien en attente : aucun manager à relancer.' }

  const { data: encadrants } = await db
    .from('inv_users')
    .select('id, email, full_name, email_unreachable_reason')
    .eq('brand', (await activeBrandId()))
    .in('role', ['manager', 'admin'])
    .eq('is_active', true)
    .in('id', [...parManager.keys()])

  let envoyes = 0
  const injoignables: string[] = []
  for (const m of encadrants ?? []) {
    if (m.email_unreachable_reason) {
      injoignables.push(`${m.full_name} (${m.email})`)
      continue
    }
    const c = parManager.get(m.id as string)!
    await deliver({
      to: { email: m.email as string, name: m.full_name as string },
      ...(await templates()).reviewReminder({
        name: m.full_name as string,
        count: c.n,
        total: round2(c.total),
        reviewEnd: cycle.reviewEnd,
        label: cycle.label,
      }),
      template: 'review_reminder',
      entityType: 'user',
      entityId: m.id as string,
    })
    envoyes++
  }

  await logAudit(db, {
    actorId: user.id,
    entityType: 'user',
    entityId: user.id,
    action: 'relance_verification',
    payload: { envoyes, en_attente: enAttente?.length ?? 0 },
  })
  revalidatePath('/validation')

  return {
    message: `Relance partie à ${envoyes} manager${envoyes > 1 ? 's' : ''} — ${enAttente?.length ?? 0} prestation(s) en attente, à valider avant le ${formatDateLong(cycle.reviewEnd)}.`,
    error: injoignables.length
      ? `Adresse à corriger, aucun message ne leur arrive : ${injoignables.join(' · ')}`
      : undefined,
  }
}

/**
 * Lever ou rétablir l'abattement sur une prestation précise.
 *
 * La règle générale se décide sur la fiche de la personne — tel taux, sauf
 * tel métier. Mais il reste des cas particuliers : un remboursement de
 * transport n'est pas une rémunération, et lui retirer 20 % de charges n'a
 * aucun sens. On ne touche donc pas à la règle, on corrige la ligne.
 *
 * Le montant convenu ne bouge pas : seul ce qui est versé se recalcule.
 */
export async function basculerAbattement(formData: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(formData.get('mission_id') ?? '')
  if (!id) return

  const db = createServiceClient()
  const { data: m } = await db
    .from('inv_missions')
    .select('id, quantity, unit_amount_ht, abatement_rate, provider_id, category_id, invoice_id, status')
    .eq('id', id)
    .eq('brand', (await activeBrandId()))
    .maybeSingle()
  if (!m || m.invoice_id) return
  if (!['submitted', 'manager_approved', 'approved'].includes(m.status)) return

  // Lever, c'est mettre à zéro. Rétablir, c'est retrouver le taux que la
  // règle aurait appliqué — pas un taux saisi au hasard.
  let taux = 0
  if (Number(m.abatement_rate ?? 0) === 0) {
    const [{ data: fiche }, { data: cat }] = await Promise.all([
      db.from('inv_providers').select('pay_abatement, abatement_exempt_poles').eq('id', m.provider_id).maybeSingle(),
      db.from('inv_categories').select('pole').eq('id', m.category_id).maybeSingle(),
    ])
    taux = tauxAbattement(fiche ?? {}, cat?.pole as Pole | undefined)
    if (!taux) return
  }

  const brut = Number(m.quantity) * Number(m.unit_amount_ht)
  await db
    .from('inv_missions')
    .update({ abatement_rate: taux, total_ht: montantVerse(brut, taux) })
    .eq('id', id)

  await logAudit(db, {
    actorId: user.id,
    entityType: 'mission',
    entityId: id,
    action: taux ? 'abattement_retabli' : 'abattement_leve',
    payload: { avant: Number(m.abatement_rate ?? 0), apres: taux, brut },
  })
  revalidatePath('/validation')
}

/**
 * Change le mois d'échéancier d'une prestation, depuis la validation
 * (Nolwenn, 30/11/2026 : « envoyer à l'échéancier de décembre »).
 *
 * On garde le mois choisi dans la ligne même (bordereau_mois) : l'envoi des
 * bordereaux et l'onglet Échéanciers le lisent, il n'y a pas d'autre endroit
 * où le mois pourrait dire autre chose. Revenir au mois prévu par la règle
 * efface le choix.
 */
export async function changerEcheancier(formData: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(formData.get('mission_id') ?? '')
  const mois = String(formData.get('mois') ?? '')
  if (!id || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mois)) return

  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { data: m } = await db
    .from('inv_missions')
    .select('id, start_date, status, bordereau_mois, invoice_id, statement_id, payroll_batch_id, provider:inv_providers(intervenant_type, tags, groupe:inv_echeancier_groupes(mois_sans_versement))')
    .eq('id', id)
    .eq('brand', ecole)
    .maybeSingle()
  // Déjà dans un bordereau, une facture ou la paie : son mois est fixé.
  if (!m || m.invoice_id || m.statement_id || m.payroll_batch_id) return
  if (!['submitted', 'manager_approved', 'approved'].includes(m.status)) return

  const qui = m.provider as unknown as QuiEcheancier
  const prevu = moisEcheancierLigne({ start_date: m.start_date }, qui, ecole, activeCycle(todayParis()).month)
  // Un mois sans versement pour cette personne ne recevrait jamais la ligne :
  // on ne l'accepte pas, et on ne remonte pas avant le mois prévu.
  if (mois < prevu || !versementCeMois(mois, qui, ecole)) return
  const nouveau = mois === prevu ? null : mois
  if ((m.bordereau_mois ?? null) === nouveau) return

  await db.from('inv_missions').update({ bordereau_mois: nouveau }).eq('id', id)
  await logAudit(db, {
    actorId: user.id,
    entityType: 'mission',
    entityId: id,
    action: 'echeancier_change',
    payload: { avant: m.bordereau_mois ?? null, apres: nouveau, prevu },
  })
  revalidatePath('/validation')
  revalidatePath('/validation/bordereaux')
}

export interface TransfertResultat {
  message?: string
  error?: string
}

/**
 * Confier un paquet de prestations à un autre manager.
 *
 * Deux situations, un même geste. Un manager s'absente — arrêt, congés,
 * départ — et ses prestations restent bloquées derrière lui : personne
 * d'autre ne les voit dans sa liste, et le bordereau part sans elles. Ou
 * bien le prestataire s'est simplement trompé de destinataire, et celui qui
 * reçoit la ligne est le premier à s'en apercevoir.
 *
 * Un manager peut donc transmettre, mais seulement ce qui lui est confié :
 * il ne déplace pas les prestations d'un collègue. L'administration, elle,
 * déplace n'importe quoi.
 *
 * Celui qui les reçoit validera en son nom : c'est lui qui répond de ce
 * qu'il approuve, et l'historique garde trace du transfert.
 */
export async function reattribuerMissions(
  _prev: TransfertResultat | null,
  formData: FormData
): Promise<TransfertResultat> {
  const user = await requireRole('manager', 'admin')
  const ids = [...new Set(formData.getAll('mission_id').map(String).filter(Boolean))]
  const vers = String(formData.get('vers') ?? '')
  if (!ids.length) return { error: 'Choisissez au moins une prestation.' }
  if (!vers) return { error: 'Choisissez la personne à qui les confier.' }

  const db = createServiceClient()
  const { data: cible } = await db
    .from('inv_users')
    .select('id, full_name, email, email_unreachable_reason')
    .eq('id', vers)
    .eq('brand', (await activeBrandId()))
    .in('role', ['manager', 'admin'])
    .eq('is_active', true)
    .maybeSingle()
  if (!cible) return { error: 'Cette personne n’encadre pas, ou n’est plus en poste.' }

  // Une prestation déjà facturée ou partie en paie ne change plus de main.
  const { data: toutes } = await db
    .from('inv_missions')
    .select('id, manager_id, provider_id, total_ht')
    .in('id', ids)
    .eq('brand', (await activeBrandId()))
    .in('status', ['submitted', 'manager_approved'])
    .is('invoice_id', null)
    .is('payroll_batch_id', null)

  // Un manager ne transmet que ce qu'on lui a confié — avec une exception :
  // il peut RÉCUPÉRER, pour lui seul, la prestation d'un de ses prestataires
  // qui s'est trompé de destinataire en déclarant. Sans ça, celui à qui la
  // ligne revient ne pouvait que demander au collègue de la lui renvoyer.
  // Jamais vers un tiers : on ne déplace pas le travail d'un collègue.
  let lignes = toutes ?? []
  if (user.role === 'manager') {
    const siennes = new Set<string>()
    if (vers === user.id) {
      const { data: fiches } = await db
        .from('inv_providers')
        .select('id')
        .eq('brand', (await activeBrandId()))
        .eq('default_manager_id', user.id)
      for (const f of fiches ?? []) siennes.add(f.id as string)
    }
    lignes = lignes.filter((l) => l.manager_id === user.id || siennes.has(l.provider_id as string))
  }

  if (!lignes.length) {
    return {
      error:
        user.role === 'manager'
          ? 'Aucune de ces prestations ne vous est confiée, ou elles ne sont plus transférables.'
          : 'Aucune de ces prestations ne peut être transférée.',
    }
  }

  const aBouger = lignes.filter((l) => l.manager_id !== cible.id)
  if (!aBouger.length) return { error: `Ces prestations sont déjà confiées à ${cible.full_name}.` }

  // Le transfert rouvre la validation : celui qui reçoit doit se prononcer
  // lui-même, sinon on lui ferait endosser l'accord de quelqu'un d'autre.
  await db
    .from('inv_missions')
    .update({
      manager_id: cible.id,
      status: 'submitted',
      manager_approved_at: null,
      manager_approved_by: null,
    })
    .in('id', aBouger.map((l) => l.id))

  const total = round2(aBouger.reduce((s, l) => s + Number(l.total_ht), 0))
  // On ne s'écrit pas à soi-même pour se signaler ce qu'on vient de prendre.
  if (!cible.email_unreachable_reason && cible.id !== user.id) {
    const cycle = cycleForDate(todayParis())
    await deliver({
      to: { email: cible.email as string, name: cible.full_name as string },
      ...(await templates()).reviewReminder({
        name: cible.full_name as string,
        count: aBouger.length,
        total,
        reviewEnd: cycle.reviewEnd,
        label: cycle.label,
      }),
      template: 'review_reminder',
      entityType: 'user',
      entityId: cible.id as string,
    })
  }

  const recuperees = aBouger.filter((l) => l.manager_id !== user.id).length

  await logAudit(db, {
    actorId: user.id,
    entityType: 'user',
    entityId: cible.id as string,
    action: 'prestations_reattribuees',
    payload: { vers: cible.full_name, lignes: aBouger.length, total, recuperees },
  })
  revalidatePath('/validation')

  const combien = `${aBouger.length} prestation${aBouger.length > 1 ? 's' : ''} (${money(total)} HT)`
  if (cible.id === user.id) {
    return {
      message:
        `${combien} récupérée${aBouger.length > 1 ? 's' : ''} : ${aBouger.length > 1 ? 'elles sont' : 'elle est'} ` +
        'dans votre liste à valider, et le manager qui ' +
        `${aBouger.length > 1 ? 'les' : 'la'} détenait ne ${aBouger.length > 1 ? 'les' : 'la'} voit plus.`,
    }
  }

  return {
    message:
      `${combien} confiée${aBouger.length > 1 ? 's' : ''} à ${cible.full_name}` +
      (cible.email_unreachable_reason
        ? ' — mais son adresse n’arrive pas, prévenez-le autrement.'
        : ', qui vient d’être prévenu par mail.'),
  }
}
