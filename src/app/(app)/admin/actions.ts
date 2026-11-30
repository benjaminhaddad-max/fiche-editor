'use server'

import { identiteExistante } from '@/lib/personnes'
import { memeNom } from '@/lib/noms'

import { revalidatePath } from 'next/cache'
import { templates } from '@/lib/email/templates'
import { deliver } from '@/lib/email/notify'
import { ibanValide, normaliserIban } from '@/lib/iban'
import { nirValide } from '@/lib/nir'
import { z } from 'zod'
import { requireRole } from '@/lib/auth'
import { logAudit } from '@/lib/audit'
import { createServerSupabase } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { EMPLOYMENTS } from '@/lib/types'
import { estIntervenant } from '@/lib/intervenant'
import { moisConsecutifs } from '@/lib/lissage-calcul'
import { activeBrand, activeBrandId } from '@/lib/brand/actif'
import { dejaDeLAutreCote, texteErreur } from '@/lib/exclusivite'

export interface AdminResult {
  error?: string
  success?: string
  fieldErrors?: Record<string, string>
}

function toFieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {}
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? '_')
    out[key] ??= issue.message
  }
  return out
}

// ============================================================
// UTILISATEURS
// ============================================================

const NewUserSchema = z.object({
  email: z.email('Email invalide.').transform((v) => v.trim().toLowerCase()),
  full_name: z.string().trim().min(2, 'Nom obligatoire.'),
  role: z.enum(['prestataire', 'manager', 'admin']),
  password: z.string().min(8, 'Le mot de passe doit faire au moins 8 caractères.'),
  legal_name: z.string().trim().optional(),
  employment_type: z.enum(EMPLOYMENTS as [string, ...string[]]).default('independant'),
  phone: z.string().trim().max(30).optional(),
})

/**
 * Cree un compte : utilisateur Supabase Auth + ligne applicative, et la fiche
 * de facturation si c'est un prestataire. Le mot de passe est provisoire, le
 * prestataire le changera a sa premiere connexion.
 */
export async function createUserAccount(
  _prev: AdminResult,
  formData: FormData
): Promise<AdminResult> {
  const admin = await requireRole('admin')

  const parsed = NewUserSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) }
  const v = parsed.data

  if (v.role === 'prestataire' && !v.legal_name?.trim()) {
    return { fieldErrors: { legal_name: 'Raison sociale obligatoire pour un prestataire.' } }
  }

  const service = createServiceClient()

  // Prestataire ou salarié, jamais les deux : on refuse avant de créer le compte.
  if (v.role === 'prestataire') {
    const conflit = await dejaDeLAutreCote(service, { nom: v.legal_name!.trim(), email: v.email, employment: v.employment_type })
      ?? (v.full_name.trim() !== v.legal_name!.trim() ? await dejaDeLAutreCote(service, { nom: v.full_name, employment: v.employment_type }) : null)
    if (conflit) return { error: conflit }
  }

  // L'identité de connexion est commune aux écoles : si elle existe déjà,
  // on la réutilise au lieu d'échouer. C'est ce qui permet à quelqu'un de
  // travailler pour deux écoles avec une seule adresse.
  const { data: created, error: authError } = await service.auth.admin.createUser({
    email: v.email,
    password: v.password,
    email_confirm: true,
  })
  const authId = created?.user?.id ?? (await identiteExistante(service, v.email))
  if (!authId) {
    return { error: `Création du compte impossible : ${authError?.message ?? 'erreur inconnue'}` }
  }

  const { data: appUser, error: userError } = await service
    .from('inv_users')
    .insert({
      auth_id: authId,
      email: v.email,
      full_name: v.full_name,
      role: v.role,
      phone: v.phone || null,
      brand: (await activeBrandId()),
    })
    .select('id')
    .single()

  if (userError || !appUser) {
    // On n'efface l'identité que si on vient de la créer : elle peut
    // appartenir à quelqu'un qui travaille déjà pour une autre école.
    if (created?.user) await service.auth.admin.deleteUser(created.user.id)
    return { error: `Création du profil impossible : ${userError?.message}` }
  }

  if (v.role === 'prestataire') {
    const { error: providerError } = await service.from('inv_providers').insert({
      user_id: appUser.id,
      brand: (await activeBrandId()),
      legal_name: v.legal_name!.trim(),
      invoice_prefix: 'FACT',
      employment_type: v.employment_type,
      phone: v.phone || null,
    })
    if (providerError) {
      return {
        error: `Compte créé, mais la fiche de facturation a échoué : ${texteErreur(providerError.message)}`,
      }
    }
  }

  const supabase = await createServerSupabase()
  await logAudit(supabase, {
    actorId: admin.id,
    entityType: 'user',
    entityId: appUser.id,
    action: 'create_account',
    payload: { role: v.role, email: v.email },
  })

  revalidatePath('/admin/equipe')
  return { success: `Compte créé pour ${v.email}.` }
}

export async function toggleUserActive(formData: FormData): Promise<void> {
  const admin = await requireRole('admin')
  const id = String(formData.get('user_id') ?? '')
  const active = formData.get('is_active') === 'true'
  if (!id || id === admin.id) return // on ne se desactive pas soi-meme

  const supabase = await createServerSupabase()
  await supabase.from('inv_users').update({ is_active: !active }).eq('id', id)

  revalidatePath('/admin/equipe')
}

// ============================================================
// PRESTATAIRES (champs pilotes par l'admin)
// ============================================================

const ProviderAdminSchema = z.object({
  provider_id: z.uuid(),
  invoice_prefix: z
    .string()
    .trim()
    .regex(/^[A-Z0-9-]{2,10}$/, 'Préfixe : 2 à 10 caractères, majuscules et chiffres.'),
  payment_terms_days: z.coerce.number<number>().int().min(0).max(120),
  pennylane_supplier_id: z
    .union([z.coerce.number<number>().int().positive(), z.literal('')])
    .transform((v) => (v === '' ? null : v)),
  default_manager_id: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
  phone: z.string().trim().max(30).optional(),
  notes: z.string().trim().max(2000).optional(),
})

export async function updateProviderAdmin(
  _prev: AdminResult,
  formData: FormData
): Promise<AdminResult> {
  const admin = await requireRole('admin')

  const parsed = ProviderAdminSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) }
  const { provider_id, ...patch } = parsed.data

  const supabase = await createServerSupabase()
  const { error } = await supabase
    .from('inv_providers')
    .update(patch)
    .eq('id', provider_id)

  if (error) return { error: `Enregistrement impossible : ${texteErreur(error.message)}` }

  await logAudit(supabase, {
    actorId: admin.id,
    entityType: 'provider',
    entityId: provider_id,
    action: 'admin_update',
  })

  revalidatePath('/admin/equipe')
  revalidatePath(`/admin/prestataires/${provider_id}`)
  return { success: 'Fiche enregistrée.' }
}

// ============================================================
// CATEGORIES DE MISSIONS
// ============================================================

const CategorySchema = z.object({
  id: z.union([z.uuid(), z.literal('')]).optional(),
  name: z.string().trim().min(2, 'Nom obligatoire.'),
  pennylane_label: z.string().trim().optional(),
  provider_label: z.string().trim().optional(),
  pennylane_category_id: z
    .union([z.coerce.number<number>().int().positive(), z.literal('')])
    .transform((v) => (v === '' ? null : v)),
  sort_order: z.coerce.number<number>().int().min(0).max(999),
  pole: z.enum(['coaching', 'professeur', 'referent', 'commercial', 'marketing', 'autres']),
  default_manager_id: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
  visible_to_provider: z.coerce.boolean<boolean>(),
  is_active: z.coerce.boolean<boolean>(),
  /** Enseignement déclaré séance par séance plutôt qu'en total d'heures. */
  requires_session: z.coerce.boolean<boolean>(),
  /** Consigne montrée au prestataire à la déclaration ; vide = aucune. */
  instruction: z.string().max(1500).optional().transform((v) => (v ?? '').trim() || null),
  /** Vide = pas de prix imposé. */
  unit_price_ht: z
    .union([z.coerce.number<number>().min(0).max(100000), z.literal('')])
    .transform((v) => (v === '' ? null : v)),
})

export async function saveCategory(
  _prev: AdminResult,
  formData: FormData
): Promise<AdminResult> {
  await requireRole('admin')

  const raw = Object.fromEntries(formData)
  const parsed = CategorySchema.safeParse({
    ...raw,
    visible_to_provider: formData.get('visible_to_provider') === 'on',
    is_active: formData.get('is_active') === 'on',
    requires_session: formData.get('requires_session') === 'on',
  })
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) }

  const { id, ...values } = parsed.data
  // Sans id_pennylane, chaque facture qui porte cette catégorie est refusée
  // par la comptabilité, et son prestataire n'est pas payé.
  if (values.is_active && values.pennylane_category_id == null && (await activeBrand()).comptabilite) {
    return {
      fieldErrors: {
        pennylane_category_id: 'Obligatoire : sans lui, les factures de cette catégorie ne partent pas dans Pennylane.',
      },
    }
  }
  const payload = {
    ...values,
    pennylane_label: values.pennylane_label || null,
    provider_label: values.provider_label || null,
  }

  const supabase = await createServerSupabase()
  const { error } = id
    ? await supabase.from('inv_categories').update(payload).eq('id', id)
    : await supabase.from('inv_categories').insert({ ...payload, brand: (await activeBrandId()) })

  if (error) return { error: `Enregistrement impossible : ${error.message}` }

  revalidatePath('/admin/categories')
  return { success: id ? 'Catégorie mise à jour.' : 'Catégorie créée.' }
}

export async function toggleCategoryVisibility(formData: FormData): Promise<void> {
  await requireRole('admin')
  const id = String(formData.get('category_id') ?? '')
  const field = String(formData.get('field') ?? '')
  const current = formData.get('current') === 'true'
  if (!id || !['visible_to_provider', 'is_active'].includes(field)) return

  const supabase = await createServerSupabase()
  await supabase
    .from('inv_categories')
    .update({ [field]: !current })
    .eq('id', id)

  revalidatePath('/admin/categories')
}

/**
 * Corrige le nom du compte de quelqu'un.
 *
 * Jusqu'ici ce nom ne s'écrivait qu'à la création du compte : une faute de
 * frappe était définitive, et personne ne pouvait la rattraper. Eloïse a
 * cherché à corriger « Bouhamsou » en « Boulamsou » sans y arriver, parce
 * que l'écran ne proposait que la fiche de facturation.
 *
 * Quand la fiche portait exactement le même nom — donc la même faute —, elle
 * est corrigée du même geste : c'est elle que lit le bordereau et que voit la
 * banque, et laisser les deux noms diverger ne ferait que déplacer le
 * problème. Si la fiche porte un autre nom, on n'y touche pas : la raison
 * sociale d'une entreprise n'est pas le nom de la personne.
 */
export async function renommerCompte(formData: FormData): Promise<void> {
  const admin = await requireRole('admin')
  const id = String(formData.get('user_id') ?? '')
  const nom = String(formData.get('full_name') ?? '').trim().slice(0, 160)
  if (!id || nom.length < 2) return

  const db = createServiceClient()
  const { data: compte } = await db
    .from('inv_users')
    .select('id, full_name, provider:inv_providers!inv_providers_user_id_fkey(id, legal_name)')
    .eq('id', id)
    .maybeSingle()
  if (!compte || memeNom(compte.full_name, nom)) return

  await db.from('inv_users').update({ full_name: nom }).eq('id', id)

  const fiche = Array.isArray(compte.provider) ? compte.provider[0] : compte.provider
  const ficheSuivie = Boolean(fiche && memeNom(fiche.legal_name, compte.full_name))
  if (ficheSuivie) {
    await db.from('inv_providers').update({ legal_name: nom }).eq('id', fiche!.id)
  }

  await logAudit(null, {
    actorId: admin.id,
    entityType: 'user',
    entityId: id,
    action: 'compte_renomme',
    payload: { avant: compte.full_name, apres: nom, fiche: ficheSuivie ? fiche!.id : null },
  })
  revalidatePath('/admin/equipe')
  if (fiche) revalidatePath(`/admin/prestataires/${fiche.id}`)
}

/** Numéro du manager, pour les SMS de la messagerie. */
export async function setUserPhone(formData: FormData): Promise<void> {
  const admin = await requireRole('admin')
  const id = String(formData.get('user_id') ?? '')
  const phone = String(formData.get('phone') ?? '').trim().slice(0, 30) || null
  if (!id) return
  await createServiceClient().from('inv_users').update({ phone }).eq('id', id)
  await logAudit(null, { actorId: admin.id, entityType: 'user', entityId: id, action: 'telephone' })
  revalidatePath('/admin/equipe')
}

/**
 * Pose ou retire une étiquette sur une fiche.
 *
 * Les étiquettes se créent en écrivant : pas de table de référence à tenir
 * à jour, et celle qui ne sert plus disparaît quand on la retire de la
 * dernière fiche.
 */
export async function changerEtiquette(fd: FormData): Promise<void> {
  await requireRole('manager', 'admin')
  const providerId = String(fd.get('provider_id') ?? '')
  const etiquette = String(fd.get('tag') ?? '').trim().slice(0, 40)
  const retirer = fd.get('retirer') === '1'
  if (!providerId || !etiquette) return

  const db = createServiceClient()
  const { data: fiche } = await db.from('inv_providers').select('id, tags').eq('id', providerId).maybeSingle()
  if (!fiche) return

  const actuelles: string[] = fiche.tags ?? []
  const tags = retirer
    ? actuelles.filter((t) => t.toLowerCase() !== etiquette.toLowerCase())
    : actuelles.some((t) => t.toLowerCase() === etiquette.toLowerCase())
      ? actuelles
      : [...actuelles, etiquette]

  await db.from('inv_providers').update({ tags }).eq('id', providerId)
  revalidatePath('/admin/equipe')
}

/**
 * Type d'intervenant de la fiche : prof, tuteur, coach, commercial, autre
 * (vide = pas classé). Choisi à la main, il n'est plus « auto » : un nouveau
 * remplissage automatique ne l'écrasera pas.
 */
export async function changerTypeIntervenant(fd: FormData): Promise<void> {
  const user = await requireRole('manager', 'admin')
  const providerId = String(fd.get('provider_id') ?? '')
  const valeur = String(fd.get('intervenant_type') ?? '')
  if (!providerId || (valeur && !estIntervenant(valeur))) return

  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { data: avant } = await db
    .from('inv_providers')
    .select('intervenant_type')
    .eq('id', providerId)
    .eq('brand', ecole)
    .maybeSingle()
  if (!avant) return
  await db
    .from('inv_providers')
    .update({ intervenant_type: valeur || null, intervenant_type_auto: false })
    .eq('id', providerId)
    .eq('brand', ecole)
  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: providerId,
    action: 'type_intervenant_change',
    payload: { avant: avant.intervenant_type, apres: valeur || null },
  })
  revalidatePath('/admin/equipe')
  revalidatePath(`/admin/prestataires/${providerId}`)
  revalidatePath('/validation/bordereaux')
}

/**
 * Ce qui a été convenu avec cette personne : la base, et le rythme.
 *
 * Deux réglages qui tiennent au contrat et non à chaque ligne. La base
 * brut/net était demandée prestation par prestation, décochée par défaut :
 * personne ne la touchait, et des nets convenus avec des vacataires
 * remontaient en brut au service paie. Le rythme dit si la personne déclare
 * chaque mois ou si son montant ne bouge pas — auquel cas il n'y a qu'à
 * valider, et la relancer n'a aucun sens.
 *
 * Ouvert aux managers : c'est le manager qui négocie le montant, et c'est
 * Shirel, manager, qui prépare la paie.
 */
export async function reglerRemuneration(fd: FormData): Promise<void> {
  const user = await requireRole('manager', 'admin')
  const providerId = String(fd.get('provider_id') ?? '')
  const base = String(fd.get('pay_basis') ?? '')
  const mode = String(fd.get('pay_mode') ?? '')
  if (!providerId) return

  const db = createServiceClient()
  // L'école de la fiche, pas celle du déploiement : un manager d'une école
  // ne règle pas la rémunération de quelqu'un d'une autre.
  const { data: fiche } = await db
    .from('inv_providers')
    .select('id, brand, employment_type')
    .eq('id', providerId)
    .eq('brand', await activeBrandId())
    .maybeSingle()
  if (!fiche) return

  await db
    .from('inv_providers')
    .update({
      // Un indépendant facture : la question brut/net ne se pose pas.
      pay_basis: fiche.employment_type === 'independant' ? null : base === 'brut' || base === 'net' ? base : null,
      pay_mode: mode === 'fixe' || mode === 'variable' ? mode : null,
    })
    .eq('id', providerId)

  await logAudit(db, {
    actorId: user.id,
    action: 'provider.remuneration',
    entityType: 'provider',
    entityId: providerId,
    payload: { pay_basis: base || null, pay_mode: mode || null },
  })
  revalidatePath(`/admin/prestataires/${providerId}`)
}

const Facturation = z.object({
  provider_id: z.uuid(),
  // Un manager connaît le statut de ses intervenants avant l'administration :
  // c'est lui qui recrute, et qui apprend qu'une personne passe en vacation.
  employment_type: z.enum(EMPLOYMENTS as [string, ...string[]]),
  legal_name: z.string().trim().min(2, 'Indiquez le nom ou la raison sociale.').max(160),
  legal_form: z.string().trim().max(60).optional(),
  // « en cours » est prévu par le contrat tant que l'auto-entreprise se crée.
  siret: z
    .string()
    .trim()
    .transform((v) => (/^en\s*cours$/i.test(v) ? 'en cours' : v.replace(/\s+/g, '')))
    .refine(
      (v) => v === '' || v === 'en cours' || /^\d{9}(\d{5})?$/.test(v),
      'Indiquez 14 chiffres (ou 9 pour un SIREN), ou « en cours ».'
    ),
  vat_number: z.string().trim().max(20).optional(),
  address_line1: z.string().trim().max(160).optional(),
  address_line2: z.string().trim().max(160).optional(),
  postal_code: z.string().trim().max(12).optional(),
  city: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(30).optional(),
  birth_date: z
    .union([z.iso.date('Date de naissance invalide.'), z.literal('')])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v)),
  social_security_number: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s/g, '').toUpperCase())
    .refine((v) => v === '' || nirValide(v), 'Numéro de sécurité sociale invalide : vérifiez les 15 caractères et la clé.')
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v)),
  iban: z.string().trim().max(40).optional(),
  bic: z.string().trim().max(15).optional(),
})

/**
 * Corrige la fiche de facturation de quelqu'un, depuis l'administration.
 *
 * La personne remplit la sienne, mais il faut pouvoir la dépanner : une
 * faute dans une adresse, un SIRET arrivé par message, une auto-entreprise
 * encore en création qu'on note « en cours ».
 *
 * Les coordonnées bancaires restent à l'administration : changer un IBAN,
 * c'est détourner un virement, et un manager n'a pas à pouvoir le faire.
 */
export async function corrigerFicheFacturation(
  _prev: AdminResult,
  formData: FormData
): Promise<AdminResult> {
  const user = await requireRole('manager', 'admin')
  const parsed = Facturation.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { fieldErrors: toFieldErrors(parsed.error) }

  const { provider_id, iban, bic, ...reste } = parsed.data
  const patch: Record<string, unknown> = { ...reste }
  if (user.role === 'admin') {
    if (iban !== undefined) {
      const propre = normaliserIban(iban)
      if (propre && !ibanValide(propre)) {
        return { fieldErrors: { iban: 'Cet IBAN ne passe pas le contrôle de clé.' } }
      }
      patch.iban = propre || null
    }
    if (bic !== undefined) patch.bic = bic || null
  }

  const db = createServiceClient()
  const { error } = await db.from('inv_providers').update(patch).eq('id', provider_id)
  if (error) return { error: `Enregistrement impossible : ${error.message}` }

  await logAudit(null, {
    actorId: user.id,
    entityType: 'provider',
    entityId: provider_id,
    action: 'fiche_corrigee',
    payload: { champs: Object.keys(patch) },
  })
  revalidatePath(`/admin/prestataires/${provider_id}`)
  revalidatePath('/admin/equipe')
  return { success: 'Fiche mise à jour.' }
}

/**
 * Corrige l'adresse email de quelqu'un.
 *
 * Elle n'est pas sur la fiche de facturation : c'est l'identifiant de
 * connexion. Une faute de frappe, et la personne ne reçoit jamais rien —
 * il faut donc pouvoir la corriger. Mais changer une adresse, c'est changer
 * qui peut entrer dans le compte : tout lien d'accès en cours est annulé,
 * l'ancienne adresse est prévenue, et le geste est journalisé.
 */
export async function changerEmail(_prev: AdminResult, formData: FormData): Promise<AdminResult> {
  const user = await requireRole('manager', 'admin')
  const providerId = String(formData.get('provider_id') ?? '')
  const nouvel = String(formData.get('email') ?? '').trim().toLowerCase()

  if (!providerId) return { error: 'Fiche introuvable.' }
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(nouvel)) {
    return { fieldErrors: { email: 'Cette adresse n’est pas valide.' } }
  }

  const db = createServiceClient()
  const { data: fiche } = await db
    .from('inv_providers')
    .select('id, legal_name, user:inv_users!inv_providers_user_id_fkey(id, email, auth_id, full_name)')
    .eq('id', providerId)
    .maybeSingle()
  const compte = Array.isArray(fiche?.user) ? fiche?.user[0] : fiche?.user
  if (!compte) return { error: 'Cette fiche n’a pas de compte : il n’y a pas d’adresse à changer.' }
  if (compte.email.toLowerCase() === nouvel) return { success: 'C’est déjà cette adresse.' }

  const { data: pris } = await db
    .from('inv_users')
    .select('id')
    .eq('brand', (await activeBrandId()))
    .ilike('email', nouvel)
    .maybeSingle()
  if (pris) return { fieldErrors: { email: 'Cette adresse est déjà utilisée par un autre compte.' } }

  const { error: eAuth } = await db.auth.admin.updateUserById(compte.auth_id, {
    email: nouvel,
    email_confirm: true,
  })
  if (eAuth) return { error: `Changement impossible : ${eAuth.message}` }

  const { error } = await db.from('inv_users').update({ email: nouvel }).eq('id', compte.id)
  if (error) return { error: `Changement impossible : ${error.message}` }

  // Un lien d'accès parti à l'ancienne adresse ne doit plus ouvrir ce compte.
  await db
    .from('inv_invitations')
    .update({ used_at: new Date().toISOString() })
    .eq('user_id', compte.id)
    .is('used_at', null)

  await deliver({
    to: { email: compte.email, name: compte.full_name },
    ...(await templates()).emailChange({ name: compte.full_name, ancienne: compte.email, nouvelle: nouvel, par: user.full_name }),
    template: 'email_change',
    entityType: 'user',
    entityId: compte.id,
  })

  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: compte.id,
    action: 'email_change',
    payload: { avant: compte.email, apres: nouvel },
  })
  revalidatePath(`/admin/prestataires/${providerId}`)
  revalidatePath('/admin/equipe')

  return {
    success: `Adresse changée en ${nouvel}. L’ancienne a été prévenue, et les liens d’accès en cours sont annulés — renvoyez-lui son accès.`,
  }
}

export interface RetraitResultat {
  message?: string
  error?: string
}

/**
 * Retire un prestataire de la plateforme.
 *
 * Deux cas, et c'est la donnée qui tranche, pas l'utilisateur. Une fiche
 * créée par erreur — rien de déclaré, rien de facturé, aucun contrat — est
 * supprimée pour de bon : la garder n'apprendrait rien à personne. Dès que
 * quelque chose est rattaché, le compte est seulement fermé : on ne
 * réécrit pas un historique de paiement.
 *
 * Un manager ne retire que les siens.
 */
export async function retirerPrestataire(
  _prev: RetraitResultat | null,
  formData: FormData
): Promise<RetraitResultat> {
  const user = await requireRole('manager', 'admin')
  const providerId = String(formData.get('provider_id') ?? '')
  if (!providerId) return { error: 'Fiche introuvable.' }

  const db = createServiceClient()
  const { data: fiche } = await db
    .from('inv_providers')
    .select('id, legal_name, default_manager_id, user_id')
    .eq('id', providerId)
    .maybeSingle()
  if (!fiche) return { error: 'Fiche introuvable.' }

  if (user.role === 'manager') {
    const { count } = await db
      .from('inv_missions')
      .select('id', { count: 'exact', head: true })
      .eq('provider_id', providerId)
      .eq('manager_id', user.id)
    if (fiche.default_manager_id !== user.id && !count) {
      return { error: 'Cette personne n’est pas rattachée à vous.' }
    }
  }

  const compte = async (table: string) =>
    (await db.from(table).select('id', { count: 'exact', head: true }).eq('provider_id', providerId)).count ?? 0
  const [missions, factures, contrats] = await Promise.all([
    compte('inv_missions'),
    compte('inv_invoices'),
    compte('inv_coaching_contracts'),
  ])
  const attaches = missions + factures + contrats

  if (attaches > 0) {
    if (!fiche.user_id) return { error: 'Cette fiche porte un historique : elle ne peut pas être retirée.' }
    await db.from('inv_users').update({ is_active: false }).eq('id', fiche.user_id)
    await logAudit(null, {
      actorId: user.id,
      entityType: 'provider',
      entityId: providerId,
      action: 'prestataire_desactive',
      payload: { missions, factures, contrats },
    })
    revalidatePath('/admin/equipe')
    return {
      message:
        `${fiche.legal_name} n’a plus accès à la plateforme. Son historique est conservé — ` +
        `${missions} prestation(s), ${factures} facture(s), ${contrats} contrat(s) — vous pouvez le rouvrir à tout moment.`,
    }
  }

  // Rien de rattaché : la fiche n'a jamais servi, on l'efface.
  const { data: compteUser } = fiche.user_id
    ? await db.from('inv_users').select('id, auth_id').eq('id', fiche.user_id).maybeSingle()
    : { data: null }

  await db.from('inv_providers').delete().eq('id', providerId)
  if (compteUser) {
    await db.from('inv_invitations').delete().eq('user_id', compteUser.id)
    await db.from('inv_users').delete().eq('id', compteUser.id)
    if (compteUser.auth_id) await db.auth.admin.deleteUser(compteUser.auth_id).catch(() => {})
  }

  await logAudit(null, {
    actorId: user.id,
    entityType: 'provider',
    entityId: providerId,
    action: 'prestataire_supprime',
    payload: { nom: fiche.legal_name },
  })
  revalidatePath('/admin/equipe')
  return { message: `${fiche.legal_name} a été supprimé : sa fiche n’avait servi à rien.` }
}

/**
 * Change le rôle d'un compte.
 *
 * Il manquait : Nolwenn a ajouté sa responsable pédagogique comme
 * prestataire et n'avait aucun moyen d'en faire un manager. Il a fallu
 * corriger en base.
 *
 * Deux garde-fous. On ne retire pas le statut de prestataire à quelqu'un
 * dont la fiche porte déjà des prestations ou des factures : elles
 * deviendraient orphelines, et c'est la comptabilité qui le découvrirait.
 * Et personne ne se retire à soi-même l'administration — il ne resterait
 * peut-être plus d'administrateur du tout.
 */
export async function changerRole(fd: FormData): Promise<void> {
  const admin = await requireRole('admin')
  const id = String(fd.get('user_id') ?? '')
  const role = String(fd.get('role') ?? '')
  if (!id || !['prestataire', 'manager', 'admin'].includes(role)) return
  if (id === admin.id) return

  const db = createServiceClient()
  const { data: compte } = await db
    .from('inv_users')
    .select('id, role, full_name, brand, provider:inv_providers!inv_providers_user_id_fkey(id)')
    .eq('id', id)
    .maybeSingle()
  if (!compte || compte.role === role) return
  // Une école ne touche pas aux comptes d'une autre.
  if (compte.brand !== 'all' && compte.brand !== (await activeBrandId())) return

  const fiche = (compte as unknown as { provider: { id: string }[] | { id: string } | null }).provider
  const ficheId = Array.isArray(fiche) ? fiche[0]?.id : fiche?.id

  if (compte.role === 'prestataire' && ficheId) {
    for (const table of ['inv_missions', 'inv_invoices', 'inv_coaching_contracts'] as const) {
      const { count } = await db
        .from(table)
        .select('id', { count: 'exact', head: true })
        .eq('provider_id', ficheId)
      if (count) return
    }
    await db.from('inv_providers').delete().eq('id', ficheId)
  }

  await db.from('inv_users').update({ role }).eq('id', id)

  if (role === 'prestataire' && !ficheId) {
    await db.from('inv_providers').insert({
      user_id: id,
      brand: await activeBrandId(),
      legal_name: compte.full_name,
      invoice_prefix: 'FACT',
      employment_type: 'independant',
    })
  }

  await logAudit(null, {
    actorId: admin.id,
    entityType: 'user',
    entityId: id,
    action: 'role_change',
    payload: { avant: compte.role, apres: role },
  })
  revalidatePath('/admin/equipe')
}

/**
 * Groupe d'échéancier : un nom, les mois sans versement, et ses membres.
 * Un prestataire n'est que dans un groupe : le cocher ici le sort de son
 * ancien groupe. Hors groupe, il suit l'échéancier par défaut.
 */
export async function enregistrerGroupeEcheancier(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('id') ?? '')
  const name = String(fd.get('name') ?? '').trim().slice(0, 80)
  if (!name) return
  const mois = [...new Set(fd.getAll('mois').map(Number))].filter((m) => Number.isInteger(m) && m >= 1 && m <= 12).sort((a, b) => a - b)
  const membres = [...new Set(fd.getAll('provider_id').map(String).filter(Boolean))]

  const db = createServiceClient()
  const ecole = await activeBrandId()
  let groupeId = id
  if (id) {
    const { data } = await db
      .from('inv_echeancier_groupes')
      .update({ name, mois_sans_versement: mois })
      .eq('id', id)
      .eq('brand', ecole)
      .select('id')
      .maybeSingle()
    if (!data) return
  } else {
    const { data } = await db
      .from('inv_echeancier_groupes')
      .insert({ name, mois_sans_versement: mois, brand: ecole })
      .select('id')
      .single()
    if (!data) return
    groupeId = data.id
  }
  // Sortis du groupe : ceux qui y étaient et ne sont plus cochés.
  const { data: avant } = await db
    .from('inv_providers')
    .select('id')
    .eq('brand', ecole)
    .eq('echeancier_groupe_id', groupeId)
  const sortis = ((avant ?? []) as { id: string }[]).map((p) => p.id).filter((p) => !membres.includes(p))
  if (sortis.length) await db.from('inv_providers').update({ echeancier_groupe_id: null }).in('id', sortis).eq('brand', ecole)
  if (membres.length) await db.from('inv_providers').update({ echeancier_groupe_id: groupeId }).in('id', membres).eq('brand', ecole)

  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: groupeId,
    action: id ? 'groupe_echeancier_modifie' : 'groupe_echeancier_cree',
    payload: { name, mois_sans_versement: mois, membres: membres.length },
  })
  revalidatePath('/admin/echeanciers')
  revalidatePath('/validation/bordereaux')
}

/**
 * Nouveau semestre : le groupe garde son nom et son calendrier, mais sa liste
 * repart de zéro (les preneurs de notes changent du S1 au S2). Les fiches
 * restent ; on recoche ceux qui reviennent, les nouveaux s'ajoutent en
 * rattachant leur première facture au groupe.
 */
export async function viderGroupeEcheancier(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('id') ?? '')
  if (!id) return
  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { data: groupe } = await db.from('inv_echeancier_groupes').select('id, name').eq('id', id).eq('brand', ecole).maybeSingle()
  if (!groupe) return
  const { data: sortis } = await db
    .from('inv_providers')
    .update({ echeancier_groupe_id: null })
    .eq('echeancier_groupe_id', id)
    .eq('brand', ecole)
    .select('id')
  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: id,
    action: 'groupe_echeancier_vide',
    payload: { name: groupe.name, membres_retires: (sortis ?? []).length },
  })
  revalidatePath('/admin/echeanciers')
  revalidatePath('/validation/bordereaux')
}

/** Supprime le groupe : ses membres retrouvent l'échéancier par défaut. */
export async function supprimerGroupeEcheancier(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('id') ?? '')
  if (!id) return
  const db = createServiceClient()
  const ecole = await activeBrandId()
  await db.from('inv_echeancier_groupes').delete().eq('id', id).eq('brand', ecole)
  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: id,
    action: 'groupe_echeancier_supprime',
    payload: {},
  })
  revalidatePath('/admin/echeanciers')
  revalidatePath('/validation/bordereaux')
}

/**
 * Étale le paiement d'un intervenant sur plusieurs mois. Le travail reste
 * déclaré et validé comme d'habitude ; chaque mois, une part est portée sur
 * la fiche de celui qui facture (le prestataire lui-même ou un tiers, comme
 * son conjoint). Rien n'est payé ni validé ici.
 */
export async function creerLissage(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const providerId = String(fd.get('provider_id') ?? '')
  const beneficiaireId = String(fd.get('beneficiaire_id') ?? '') || providerId
  const debut = String(fd.get('mois_debut') ?? '')
  const fin = String(fd.get('mois_fin') ?? '')
  const premier = String(fd.get('premier_mois') ?? '')
  const n = Math.round(Number(fd.get('parts') ?? 0))
  const moisOk = (m: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m)
  if (!providerId || !moisOk(debut) || !moisOk(fin) || !moisOk(premier) || fin < debut || !(n >= 2 && n <= 12)) return
  const titre = String(fd.get('titre') ?? '').trim().slice(0, 120) || 'Paiement étalé'

  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { data: fiches } = await db.from('inv_providers').select('id').eq('brand', ecole).in('id', [providerId, beneficiaireId])
  if ((fiches ?? []).length < (providerId === beneficiaireId ? 1 : 2)) return

  const { data: plan } = await db
    .from('inv_lissages')
    .insert({
      brand: ecole,
      provider_id: providerId,
      beneficiaire_id: beneficiaireId,
      titre,
      mois_debut_source: debut,
      mois_fin_source: fin,
      created_by: user.id,
    })
    .select('id')
    .single()
  if (!plan) return
  await db
    .from('inv_lissage_echeances')
    .insert(moisConsecutifs(premier, n).map((mois, i) => ({ lissage_id: plan.id, rang: i + 1, mois, montant_ht: 0 })))
  await logAudit(null, {
    actorId: user.id,
    entityType: 'user',
    entityId: plan.id,
    action: 'lissage_cree',
    payload: { provider_id: providerId, beneficiaire_id: beneficiaireId, debut, fin, premier, parts: n },
  })
  revalidatePath('/admin/echeanciers')
  revalidatePath('/validation/bordereaux')
}

/** Arrête l'étalement : ce qui est déjà porté reste, le reste revient au bordereau normal. */
export async function arreterLissage(fd: FormData): Promise<void> {
  const user = await requireRole('admin')
  const id = String(fd.get('id') ?? '')
  if (!id) return
  const db = createServiceClient()
  const ecole = await activeBrandId()
  const { data: plan } = await db.from('inv_lissages').update({ actif: false }).eq('id', id).eq('brand', ecole).select('id').maybeSingle()
  if (!plan) return
  await db.from('inv_missions').update({ status: 'approved' }).eq('lissage_id', id).eq('status', 'lissee')
  await logAudit(null, { actorId: user.id, entityType: 'user', entityId: id, action: 'lissage_arrete', payload: {} })
  revalidatePath('/admin/echeanciers')
  revalidatePath('/validation/bordereaux')
}
