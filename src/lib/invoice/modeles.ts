import { netAuteur, plafondAnnuel } from '@/lib/invoice/net-auteur'
import { renderInvoicePdf, type AuteurPdf } from '@/lib/invoice/pdf'
import type { BrandId } from '@/lib/brand'
import type { Invoice, InvoiceLine, IssuerSnapshot } from '@/lib/types'

/**
 * Modèles de factures à remettre aux intervenants qui ne passent pas par la
 * plateforme (Nolwenn, 01/12/2026) : le même rendu que les notes et factures
 * qu'Invoice génère, avec des champs entre crochets à remplacer et un montant
 * d'exemple. Le destinataire est la société de la marque active.
 */
export type ModeleFacture = 'droits-auteur' | 'auto-entrepreneur'

export const MODELES: Record<ModeleFacture, { titre: string; detail: string; fichier: string }> = {
  'droits-auteur': {
    titre: 'Note de droits d’auteur',
    detail: 'Preneurs de notes, tuteurs et auteurs payés en droits d’auteur (précompte 16,03 %, modèle 2).',
    fichier: 'Modele-note-droits-auteur.pdf',
  },
  'auto-entrepreneur': {
    titre: 'Facture auto-entrepreneur',
    detail: 'Coachs et intervenants micro-entrepreneurs, TVA non applicable (art. 293 B du CGI).',
    fichier: 'Modele-facture-auto-entrepreneur.pdf',
  },
}

const EMETTEUR: IssuerSnapshot = {
  legal_name: '[Prénom NOM]',
  legal_form: null,
  siret: null,
  vat_number: null,
  address_line1: '[Adresse]',
  address_line2: null,
  postal_code: '[Code postal]',
  city: '[Ville]',
  country: 'France',
  email: '[adresse e-mail]',
  phone: '[téléphone]',
  iban: '[IBAN]',
  bic: '[BIC]',
  vat_regime: 'franchise',
}

export async function renderModele(modele: ModeleFacture, brand: BrandId): Promise<Buffer> {
  const auteur = modele === 'droits-auteur'
  const annee = new Date().getFullYear()
  const brut = 1000
  const invoice: Invoice = {
    id: 'modele',
    provider_id: 'modele',
    brand,
    number: auteur ? '[N° de la note, ex. 1]' : '[N° de facture, ex. 2026-001]',
    status: 'draft',
    kind: 'misc',
    validated_at: null,
    category_id: null,
    description: null,
    ai_check: null,
    channel: null,
    issue_date: `${annee}-01-01`,
    due_date: `${annee}-01-31`,
    period_start: null,
    period_end: null,
    issuer_snapshot: auteur ? EMETTEUR : { ...EMETTEUR, siret: '[SIRET, 14 chiffres]' },
    subtotal_ht: brut,
    vat_rate: 0,
    vat_amount: 0,
    total_ttc: brut,
    pdf_path: null,
    da_model: auteur ? '2' : null,
    pdf_source: 'generated',
    uploaded_filename: null,
    uploaded_at: null,
    reminder_count: 0,
    last_reminder_at: null,
    issued_at: null,
    sent_at: null,
    paid_at: null,
    pennylane_status: 'not_synced',
    pennylane_invoice_id: null,
    pennylane_file_attachment_id: null,
    pennylane_error: null,
    pennylane_synced_at: null,
    created_at: `${annee}-01-01T00:00:00Z`,
  }
  const lines: InvoiceLine[] = [
    {
      id: 'ligne',
      invoice_id: 'modele',
      mission_id: null,
      description: auteur
        ? '[Objet, ex. Prise de notes PASS Marseille, semestre 1]'
        : '[Objet, ex. Coaching PASS, mois de novembre]',
      category_name: '[Catégorie]',
      pennylane_category_id: null,
      pricing_type: 'forfait_mission',
      quantity: 1,
      unit_amount_ht: brut,
      total_ht: brut,
      vat_rate: 0,
      vat_amount: 0,
      total_ttc: brut,
      period_label: '[Période]',
      sort_order: 0,
    },
  ]
  const da: AuteurPdf | undefined = auteur
    ? {
        secu: '[N° de sécurité sociale]',
        naissance: null,
        bases: {},
        mentionRepli: null,
        paysResidence: 'France',
        a1: { numero: null, emetteur: null, debut: null, fin: null },
        plafond: { montant: plafondAnnuel(annee), annee },
        retenueSource: null,
        ...netAuteur([{ total_ht: brut, pay_basis: 'brut' }], 2, { annee }),
      }
    : undefined
  return renderInvoicePdf(invoice, lines, da)
}
