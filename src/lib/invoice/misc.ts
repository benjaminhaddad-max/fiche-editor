import Anthropic from '@anthropic-ai/sdk'
import { INVOICE_BUCKET, uploadedPdfPath } from '@/lib/invoice/store'
import { addDays, round2 } from '@/lib/format'
import { createServiceClient } from '@/lib/supabase/service'
import { activeBrandScope, activeBrandId } from '@/lib/brand/actif'
import { BRANDS, estSiretMaison } from '@/lib/brand/config'

/** Ce qu'on lit sur une facture fournisseur quelconque. */
export interface LectureFournisseur {
  fournisseur: {
    nom: string | null
    siret: string | null
    tva_intracom: string | null
    adresse: string | null
    code_postal: string | null
    ville: string | null
    email: string | null
    iban: string | null
  }
  numero: string | null
  date: string | null
  echeance: string | null
  objet: string | null
  total_ht: number | null
  montant_tva: number | null
  total_ttc: number | null
  taux_tva: number | null
  categorie: string | null
  avertissement: string | null
}

/**
 * Un champ absent se dit par une chaîne vide, pas par `null`.
 *
 * L'API refuse un schéma qui passe seize paramètres à type multiple — le
 * coût de compilation explose. Celui-ci en comptait dix-huit : toutes les
 * factures déposées à l'adresse de dépôt repartaient en « Lecture
 * impossible : 400 ». Seuls les montants gardent donc `null`, parce que
 * zéro y est une valeur comme une autre ; pour le texte, le vide suffit à
 * dire l'absence.
 */
const texte = (description: string) => ({
  type: 'string',
  description: `${description} Chaîne vide si l’information ne figure pas sur le document.`,
})
const nombre = (description: string) => ({ type: ['number', 'null'], description })

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    fournisseur: {
      type: 'object',
      additionalProperties: false,
      properties: {
        nom: texte('Raison sociale ou nom de l’émetteur de la facture (pas Diploma Santé).'),
        siret: texte('SIRET (14 chiffres) ou SIREN (9 chiffres) de l’émetteur, chiffres seulement.'),
        tva_intracom: texte('Numéro de TVA intracommunautaire de l’émetteur.'),
        adresse: texte('Rue de l’émetteur.'),
        code_postal: texte('Code postal de l’émetteur.'),
        ville: texte('Ville de l’émetteur.'),
        email: texte('Email de l’émetteur.'),
        iban: texte('IBAN de l’émetteur.'),
      },
      required: ['nom', 'siret', 'tva_intracom', 'adresse', 'code_postal', 'ville', 'email', 'iban'],
    },
    numero: texte('Numéro de la facture.'),
    date: texte('Date d’émission au format AAAA-MM-JJ.'),
    echeance: texte('Date d’échéance au format AAAA-MM-JJ.'),
    objet: texte('Objet de la facture en une ligne.'),
    total_ht: nombre('Total hors taxes.'),
    montant_tva: nombre('Montant total de TVA (0 si non applicable).'),
    total_ttc: nombre('Total toutes taxes comprises, net à payer.'),
    taux_tva: nombre('Taux de TVA principal en pourcentage (20, 10, 5.5, 0).'),
    categorie: texte('La catégorie la plus adaptée, recopiée exactement depuis la liste fournie.'),
    avertissement: texte('Une phrase si le document n’est pas une facture, est illisible, ou si les totaux ne se recoupent pas.'),
  },
  required: ['fournisseur', 'numero', 'date', 'echeance', 'objet', 'total_ht', 'montant_tva', 'total_ttc', 'taux_tva', 'categorie', 'avertissement'],
} as const

/** Nos propres sociétés (toutes marques) : elles sont le client, jamais l'émetteur. */
function societesMaison(): { nom: string; siret: string }[] {
  return Object.values(BRANDS).map((b) => ({ nom: b.company.name, siret: (b.company.siret ?? '').replace(/\D/g, '') }))
}

/**
 * Vrai si l'« émetteur » lu est en fait l'une de nos sociétés — un reçu
 * qu'on a nous-mêmes émis, ou une note d'auteur dont la lecture a pris le
 * destinataire (Medibox France) pour l'émetteur.
 */
export function emetteurEstMaison(f: LectureFournisseur['fournisseur']): boolean {
  if (estSiretMaison(f.siret)) return true
  const nom = norm(f.nom)
  return !!nom && societesMaison().some((m) => norm(m.nom) === nom)
}

export async function lireFactureFournisseur(pdf: Buffer, categories: string[]): Promise<LectureFournisseur> {
  const client = new Anthropic()
  const client_ = BRANDS[await activeBrandId()].company
  const maison = societesMaison()
    .map((m) => `- ${m.nom} (SIRET ${m.siret})`)
    .join('\n')
  const response = await client.messages.create({
    model: 'claude-opus-5',
    max_tokens: 16000,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [
      {
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } },
          {
            type: 'text',
            text: `Cette facture a été adressée à ${client_.name}, qui en est le CLIENT (le destinataire). Extrais l'identité de l'ÉMETTEUR (le fournisseur, celui qui est payé) et les montants, tels qu'ils sont écrits, sans rien inventer : un champ texte absent vaut une chaîne vide, un montant absent vaut null.

L'émetteur n'est JAMAIS l'une de nos sociétés, même si son nom, son adresse ou son SIRET sont imprimés en gros sur le document :
${maison}
Une note de droits d'auteur est émise par l'auteur, une personne physique (nom, adresse, numéro de sécurité sociale ou SIRET éventuel) : c'est lui l'émetteur, et notre société n'y figure que comme destinataire. Si la seule partie identifiable autre que nous est l'émetteur, prends-la. Si le document est en réalité émis PAR l'une de nos sociétés (reçu ou facture adressée à un élève ou un client), laisse le fournisseur vide et explique-le dans "avertissement".

Catégories comptables possibles (recopie exactement l'une d'elles dans "categorie", ou "Autres") :
${categories.map((c) => `- ${c}`).join('\n')}`,
          },
        ],
      },
    ],
  })
  if (response.stop_reason === 'refusal') throw new Error('La lecture du document a été refusée.')
  const bloc = response.content.find((b) => b.type === 'text')
  if (!bloc || bloc.type !== 'text') throw new Error('Aucun contenu lisible dans la réponse.')

  // Le schéma dit l'absence par une chaîne vide ; le reste du code lit des
  // `null`. On rétablit la convention ici, en un seul endroit.
  const lu = JSON.parse(bloc.text) as Record<string, unknown>
  const vide = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const f = (lu.fournisseur ?? {}) as Record<string, unknown>
  return {
    fournisseur: {
      nom: vide(f.nom),
      siret: vide(f.siret),
      tva_intracom: vide(f.tva_intracom),
      adresse: vide(f.adresse),
      code_postal: vide(f.code_postal),
      ville: vide(f.ville),
      email: vide(f.email),
      iban: vide(f.iban),
    },
    numero: vide(lu.numero),
    date: vide(lu.date),
    echeance: vide(lu.echeance),
    objet: vide(lu.objet),
    total_ht: typeof lu.total_ht === 'number' ? lu.total_ht : null,
    montant_tva: typeof lu.montant_tva === 'number' ? lu.montant_tva : null,
    total_ttc: typeof lu.total_ttc === 'number' ? lu.total_ttc : null,
    taux_tva: typeof lu.taux_tva === 'number' ? lu.taux_tva : null,
    categorie: vide(lu.categorie),
    avertissement: vide(lu.avertissement),
  }
}

const norm = (s: string | null | undefined) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** Taux déclaré, ou déduit des montants et ramené au taux légal le plus proche. */
function tauxTva(l: LectureFournisseur): number {
  if (l.taux_tva !== null && [0, 2.1, 5.5, 10, 20].includes(l.taux_tva)) return l.taux_tva
  if (!l.total_ht || !l.montant_tva) return 0
  const brut = (l.montant_tva / l.total_ht) * 100
  return [0, 2.1, 5.5, 10, 20].reduce((a, b) => (Math.abs(b - brut) < Math.abs(a - brut) ? b : a))
}

export interface FactureDiverseResultat {
  ok: boolean
  error?: string
  invoiceId?: string
  fournisseur?: string
  numero?: string
  totalTtc?: number
  fournisseurCree?: boolean
  avertissement?: string | null
}

/**
 * Enregistre une facture fournisseur quelconque, directement « validée » :
 * elle n'attend plus qu'un clic pour partir dans Pennylane.
 *
 * Le fournisseur est retrouvé par SIRET, puis par email, puis par nom ; à
 * défaut, une fiche sans compte est créée à partir de la facture — la
 * personne n'aura pas d'accès à Diploma Invoice.
 */
export async function enregistrerFactureDiverse(input: {
  pdf: Buffer
  filename: string
  submittedBy: string | null
  channel: 'upload' | 'email'
  emailMessageId?: string | null
  /** Adresse qui a envoyé le message, quand la facture vient de la boîte. */
  inboundFrom?: string | null
  /** Comment le manager a été retrouvé. Vide = facture encore à rattacher. */
  inboundMatch?: 'adresse' | 'ia' | 'manuel' | 'groupe' | null
  categoryId?: string | null
  /**
   * Fournisseur désigné par celui qui dépose (un admin qui dépose la facture
   * d'un commercial ou d'un closer, demande de Benjamin Koskas du 01/12/2026) :
   * la facture lui est rattachée sans chercher ni créer de fiche.
   */
  providerId?: string | null
}): Promise<FactureDiverseResultat> {
  const db = createServiceClient()
  const { data: cats } = await db
    .from('inv_categories')
    .select('id, name, pennylane_category_id')
    .in('brand', (await activeBrandScope()))
    .eq('is_active', true)
  const categories = cats ?? []

  let lu: LectureFournisseur
  try {
    lu = await lireFactureFournisseur(input.pdf, categories.map((c) => c.name))
  } catch (err) {
    // Le détail technique reste dans les journaux : renvoyer une erreur
    // d'API à l'expéditeur, c'est lui demander de déboguer notre code.
    console.error('[facture diverse] lecture impossible', err)
    return {
      ok: false,
      error:
        'Le document n’a pas pu être analysé. Vérifiez qu’il s’agit bien d’une facture au format PDF, puis renvoyez-le ; si cela se reproduit, prévenez la comptabilité.',
    }
  }

  if (emetteurEstMaison(lu.fournisseur)) {
    return {
      ok: false,
      error:
        'Ce document est émis par notre propre société (reçu ou facture à un élève), pas par un fournisseur : il n’a pas été enregistré. Pour une note de droits d’auteur, l’auteur doit y figurer comme émetteur.',
    }
  }
  // ---- Fournisseur désigné : il prime sur ce que dit la lecture.
  let designe: { id: string; legal_name: string; siret: string | null; contact_email: string | null; echeancier_groupe_id: string | null } | null = null
  if (input.providerId) {
    const { data } = await db
      .from('inv_providers')
      .select('id, legal_name, siret, contact_email, echeancier_groupe_id')
      .eq('id', input.providerId)
      .eq('brand', await activeBrandId())
      .maybeSingle()
    if (!data) return { ok: false, error: 'Le fournisseur choisi est introuvable dans cette marque.' }
    designe = data
  }
  const nom = designe?.legal_name ?? lu.fournisseur.nom?.trim()
  const ttc = lu.total_ttc ?? (lu.total_ht !== null ? round2(lu.total_ht + (lu.montant_tva ?? 0)) : null)
  if (!nom || ttc === null) {
    return { ok: false, error: lu.avertissement ?? 'Fournisseur ou montant illisible sur ce document.' }
  }
  const taux = tauxTva(lu)
  const ht = lu.total_ht ?? round2(ttc / (1 + taux / 100))
  const tva = lu.montant_tva ?? round2(ttc - ht)

  // ---- Fournisseur
  const siret = (lu.fournisseur.siret ?? '').replace(/\D/g, '') || null
  const { data: fiches } = await db
    .from('inv_providers')
    .select('id, legal_name, siret, contact_email, echeancier_groupe_id, user:inv_users!inv_providers_user_id_fkey(email)')
    .eq('brand', (await activeBrandId()))
  const liste = (fiches ?? []) as unknown as {
    id: string
    legal_name: string
    siret: string | null
    contact_email: string | null
    echeancier_groupe_id: string | null
    user: { email: string } | null
  }[]
  const email = lu.fournisseur.email?.toLowerCase() ?? null
  // L'adresse d'envoi compte aussi : un preneur de notes sans compte écrit
  // depuis sa boîte, qui n'est pas forcément celle imprimée sur sa facture.
  const envoi = input.inboundFrom?.toLowerCase().trim() || null
  const memeAdresse = (f: (typeof liste)[number], a: string) =>
    f.contact_email?.toLowerCase() === a || f.user?.email?.toLowerCase() === a
  let fiche =
    (designe && { ...designe, user: null }) ||
    (siret && liste.find((f) => (f.siret ?? '').replace(/\D/g, '') === siret)) ||
    (email && liste.find((f) => memeAdresse(f, email))) ||
    (envoi && liste.find((f) => memeAdresse(f, envoi))) ||
    liste.find((f) => norm(f.legal_name) === norm(nom)) ||
    null

  let cree = false
  if (!fiche) {
    const { data: nouvelle, error } = await db
      .from('inv_providers')
      .insert({
        user_id: null,
        brand: (await activeBrandId()),
        legal_name: nom,
        siret,
        vat_number: lu.fournisseur.tva_intracom,
        address_line1: lu.fournisseur.adresse,
        postal_code: lu.fournisseur.code_postal,
        city: lu.fournisseur.ville,
        contact_email: email ?? envoi,
        iban: lu.fournisseur.iban?.replace(/\s+/g, '') ?? null,
        vat_regime: taux > 0 ? 'normal' : 'franchise',
        vat_rate: taux,
        invoice_mode: 'uploaded',
        employment_type: 'independant',
        onboarding_complete: true,
        notes: 'Fournisseur créé automatiquement depuis une facture diverse — pas de compte Diploma Invoice.',
      })
      .select('id, legal_name, siret, contact_email, echeancier_groupe_id')
      .single()
    if (error || !nouvelle) return { ok: false, error: `Création du fournisseur impossible : ${error?.message}` }
    fiche = { ...nouvelle, user: null }
    cree = true
  }

  // ---- Catégorie
  const categorie =
    categories.find((c) => c.id === input.categoryId) ??
    categories.find((c) => c.name === lu.categorie) ??
    categories.find((c) => c.name === 'Autres') ??
    categories[0]

  // ---- Facture
  const date = lu.date && /^\d{4}-\d{2}-\d{2}$/.test(lu.date) ? lu.date : new Date().toISOString().slice(0, 10)
  const numero = lu.numero?.trim() || `DIV-${date}-${Date.now().toString(36).toUpperCase()}`
  const now = new Date().toISOString()

  const { data: facture, error } = await db
    .from('inv_invoices')
    .insert({
      provider_id: fiche.id,
      number: numero,
      // Sans manager identifié, la facture reste « transmise » : elle
      // apparaît dans la pile à valider avec l'adresse de l'expéditeur,
      // et n'entre en compta qu'une fois rattachée.
      status: input.submittedBy ? 'validated' : 'sent',
      kind: 'misc',
      issue_date: date,
      due_date: lu.echeance && /^\d{4}-\d{2}-\d{2}$/.test(lu.echeance) ? lu.echeance : addDays(date, 30),
      issuer_snapshot: {
        legal_name: nom,
        legal_form: null,
        siret,
        vat_number: lu.fournisseur.tva_intracom,
        address_line1: lu.fournisseur.adresse,
        address_line2: null,
        postal_code: lu.fournisseur.code_postal,
        city: lu.fournisseur.ville,
        country: 'France',
        email: email ?? '',
        phone: null,
        iban: lu.fournisseur.iban,
        bic: null,
        vat_regime: taux > 0 ? 'normal' : 'franchise',
      },
      subtotal_ht: ht,
      vat_rate: taux,
      vat_amount: tva,
      total_ttc: ttc,
      pdf_source: 'uploaded',
      uploaded_filename: input.filename,
      uploaded_at: now,
      issued_at: now,
      sent_at: now,
      validated_at: input.submittedBy ? now : null,
      validated_by: input.submittedBy,
      submitted_by: input.submittedBy,
      category_id: categorie?.id ?? null,
      description: lu.objet,
      channel: input.channel,
      email_message_id: input.emailMessageId ?? null,
      inbound_from: input.inboundFrom ?? null,
      // Expéditeur inconnu, mais fournisseur membre d'un groupe d'échéancier
      // (les preneurs de notes, sans compte) : la facture est reconnue par
      // son groupe et rejoint les factures reçues, sans passer par « À rattacher ».
      inbound_match: input.inboundMatch ?? (input.channel === 'email' && fiche.echeancier_groupe_id ? 'groupe' : null),
      ai_check: {
        checked_at: now,
        expected_ht: null,
        read_ht: ht,
        read_number: lu.numero,
        matches: null,
        message: lu.avertissement,
      },
    })
    .select('id')
    .single()

  if (error) {
    if (error.code === '23505') {
      return { ok: false, error: `La facture ${numero} de ${nom} est déjà enregistrée.` }
    }
    return { ok: false, error: `Enregistrement impossible : ${error.message}` }
  }

  const path = uploadedPdfPath(fiche.id, facture.id)
  const { error: stockage } = await db.storage
    .from(INVOICE_BUCKET)
    .upload(path, input.pdf, { contentType: 'application/pdf', upsert: true })
  if (stockage) {
    await db.from('inv_invoices').delete().eq('id', facture.id)
    return { ok: false, error: `Stockage du PDF impossible : ${stockage.message}` }
  }

  await db.from('inv_invoices').update({ pdf_path: path }).eq('id', facture.id)
  await db.from('inv_invoice_lines').insert({
    invoice_id: facture.id,
    mission_id: null,
    description: lu.objet ?? `Facture ${numero}`,
    category_name: categorie?.name ?? 'Autres',
    pennylane_category_id: categorie?.pennylane_category_id ?? null,
    pricing_type: 'forfait_mission',
    quantity: 1,
    unit_amount_ht: ht,
    total_ht: ht,
    vat_rate: taux,
    vat_amount: tva,
    total_ttc: ttc,
    period_label: null,
    sort_order: 1,
  })

  return {
    ok: true,
    invoiceId: facture.id,
    fournisseur: nom,
    numero,
    totalTtc: ttc,
    fournisseurCree: cree,
    avertissement: lu.avertissement,
  }
}

/** Les fiches de la marque, pour choisir à qui rattacher une facture déposée par un admin. */
export async function fournisseursPourDepot(): Promise<{ id: string; label: string }[]> {
  const { data } = await createServiceClient()
    .from('inv_providers')
    .select('id, legal_name, employment_type')
    .eq('brand', await activeBrandId())
    .order('legal_name')
  return (data ?? []).map((f) => ({ id: f.id, label: f.legal_name }))
}
