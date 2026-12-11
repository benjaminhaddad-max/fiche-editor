import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'
import { formatDate, money } from '@/lib/format'
import { createServiceClient } from '@/lib/supabase/service'
import { auteurDe, loadInvoiceForRender } from '@/lib/invoice/store'
import type { AuteurPdf } from '@/lib/invoice/pdf'
import { MENTION_M3, type LignePrecompte } from '@/lib/invoice/net-auteur'
import { societeDe, type Invoice } from '@/lib/types'

/**
 * Certification de précompte remise à l'artiste-auteur (obligation du
 * diffuseur, arrêté du 19 avril 1995 modifié ; demande de Nolwenn du
 * 01/12/2026). Le contenu suit docs/droits-auteur/modeles-certification-precompte.md :
 * brut, précompte ligne par ligne, net = brut − précompte, bloc État pour
 * information, date du versement. Ni IBAN, ni contribution diffuseur.
 *
 * Elle se tire de toute note de droits d'auteur PAYÉE, générée par Invoice ou
 * déposée en PDF (le calcul part alors des lignes de la note, lues en brut).
 */

const DIFFUSEUR_APE = '8211Z'
const URSSAF = 'Urssaf Limousin, 11 rue Camille Pelletan, 87000 Limoges'
const REFERENCES =
  'Articles L. 382-5 et R. 382-27 du code de la sécurité sociale – Arrêté du 19 avril 1995 modifié par ' +
  'l’arrêté du 22 février 2019 – Décret n° 2020-1095 du 28 août 2020'

const arrondi = (n: number) => Math.round(n * 100) / 100

/**
 * Le précompte est retenu sur les notes payées à partir du 13/11/2026 ; les
 * notes payées avant l'ont été sans retenue (cf. ModeApercu 'non_retenu') : une
 * certification de précompte y attesterait une retenue qui n'a pas eu lieu.
 */
export const DEBUT_PRECOMPTE = '2026-11-13'

/** Une note payée donne-t-elle droit à une certification ? (pour afficher le bouton) */
export const certificatPossible = (paidAt: string | null | undefined) => !!paidAt && paidAt.slice(0, 10) >= DEBUT_PRECOMPTE

export interface Certificat {
  invoice: Invoice
  auteur: AuteurPdf
  identite: {
    nom: string
    adresse: string
    nir: string | null
  }
  /** Brut − précompte : le net que la certification atteste. */
  netCertifie: number
  /** Le net réellement fixé sur la note, s'il diffère du net certifié. */
  ecart: { netVerse: number; difference: number } | null
}

export type RefusCertificat = { refus: string }

/** Les données d'une certification, ou la raison pour laquelle on ne peut pas l'établir. */
export async function donneesCertificat(invoiceId: string): Promise<Certificat | RefusCertificat> {
  const loaded = await loadInvoiceForRender(invoiceId)
  if (!loaded) return { refus: 'Note introuvable.' }
  const { invoice, lines } = loaded
  if (!invoice.paid_at) {
    return { refus: 'La certification atteste une somme versée : elle s’établit une fois la note payée.' }
  }
  if (!certificatPossible(invoice.paid_at)) {
    return {
      refus: 'Note payée avant le 13/11/2026, sans précompte retenu : pas de certification de précompte pour elle.',
    }
  }
  const auteur = await auteurDe(invoice, lines)
  if (!auteur) return { refus: 'Ce fournisseur n’est pas payé en droits d’auteur.' }

  const { data: fiche } = await createServiceClient()
    .from('inv_providers')
    .select('legal_name, address_line1, address_line2, postal_code, city, country, social_security_number')
    .eq('id', invoice.provider_id)
    .maybeSingle()
  const f = (fiche ?? {}) as Record<string, string | null>
  const ville = [f.postal_code, f.city].filter(Boolean).join(' ')
  const adresse = [f.address_line1, f.address_line2, ville, f.country].filter((x) => x && x.trim()).join(', ')

  const retenu = auteur.precompte.reduce((t, l) => t + l.montant, 0)
  const netCertifie = arrondi(auteur.brutTotal - retenu)
  const netVerse = invoice.net_convenu != null ? Number(invoice.net_convenu) : null
  const ecart =
    netVerse != null && Math.abs(netVerse - netCertifie) >= 0.01
      ? { netVerse, difference: arrondi(netCertifie - netVerse) }
      : null

  return {
    invoice,
    auteur,
    identite: {
      nom: f.legal_name ?? invoice.issuer_snapshot.legal_name,
      adresse: adresse || '—',
      nir: auteur.secu ?? (f.social_security_number?.trim() || null),
    },
    netCertifie,
    ecart,
  }
}

const s = StyleSheet.create({
  page: { paddingTop: 36, paddingBottom: 48, paddingHorizontal: 40, fontSize: 8.5, fontFamily: 'Helvetica', color: '#1d1a2b' },
  titre: { fontSize: 15, fontFamily: 'Helvetica-Bold', textAlign: 'center' },
  sousTitre: { fontSize: 9, textAlign: 'center', marginTop: 3, color: '#4a4560' },
  refs: { fontSize: 7, textAlign: 'center', marginTop: 4, color: '#6b6585' },
  projet: { marginTop: 8, padding: 6, backgroundColor: '#FEF3C7', color: '#92400E', fontFamily: 'Helvetica-Bold', textAlign: 'center' },
  bloc: { marginTop: 12 },
  blocTitre: { fontFamily: 'Helvetica-Bold', fontSize: 9, marginBottom: 4, paddingBottom: 2, borderBottomWidth: 1, borderBottomColor: '#5B3FD1' },
  info: { flexDirection: 'row', marginBottom: 2 },
  etiquette: { width: 190, color: '#4a4560' },
  valeur: { flex: 1, fontFamily: 'Helvetica-Bold' },
  tete: { flexDirection: 'row', backgroundColor: '#EFEAFE', paddingVertical: 4, paddingHorizontal: 4 },
  rang: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 4, borderBottomWidth: 0.5, borderBottomColor: '#E6E0FA' },
  rangFort: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 4, backgroundColor: '#F6F3FF' },
  cLib: { flex: 1, paddingRight: 6 },
  cAss: { width: 70, textAlign: 'right' },
  cTaux: { width: 46, textAlign: 'right' },
  cMont: { width: 70, textAlign: 'right' },
  gras: { fontFamily: 'Helvetica-Bold' },
  net: { marginTop: 10, flexDirection: 'row', justifyContent: 'space-between', padding: 7, backgroundColor: '#2A1F5C' },
  netTexte: { color: '#ffffff', fontFamily: 'Helvetica-Bold', fontSize: 10 },
  note: { marginTop: 10, fontSize: 7.5, color: '#4a4560', lineHeight: 1.45 },
  signature: { marginTop: 16, flexDirection: 'row', justifyContent: 'space-between' },
  cadreSignature: { width: 230, height: 60, borderWidth: 0.5, borderColor: '#B9B0DA', marginTop: 4 },
  pied: { position: 'absolute', bottom: 22, left: 40, right: 40, textAlign: 'center', fontSize: 6.5, color: '#8B82A6' },
})

const pct = (t: number) => `${(Math.round(t * 10000) / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2 })} %`

function Info({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <View style={s.info}>
      <Text style={s.etiquette}>{label}</Text>
      <Text style={s.valeur}>{value?.trim() ? value : '—'}</Text>
    </View>
  )
}

const LIBELLES: Record<string, { texte: string; assiette: (b: number) => number }> = {
  'Vieillesse plafonnée': {
    texte: 'Cotisation vieillesse plafonnée précomptée (6,90 % du brut HT dans la limite du plafond annuel, dont 0,75 point pris en charge par l’État)',
    assiette: (b) => b,
  },
  CSG: { texte: 'CSG précomptée (9,20 % de 98,25 % du brut HT)', assiette: (b) => arrondi(b * 0.9825) },
  CRDS: { texte: 'CRDS précomptée (0,50 % de 98,25 % du brut HT)', assiette: (b) => arrondi(b * 0.9825) },
  'Formation professionnelle': {
    texte: 'Contribution à la formation professionnelle (CFP) précomptée (0,35 % du brut HT)',
    assiette: (b) => b,
  },
}

function LignePrec({ l, brut }: { l: LignePrecompte; brut: number }) {
  const d = LIBELLES[l.libelle]
  const assiette = d ? d.assiette(brut) : brut
  // Le taux affiché est celui de la ligne, sur son assiette (9,20 % et non 9,04 %).
  const taux = assiette > 0 && d && assiette !== brut ? l.taux / 0.9825 : l.taux
  return (
    <View style={s.rang}>
      <Text style={s.cLib}>{d?.texte ?? l.libelle}</Text>
      <Text style={s.cAss}>{money(assiette)}</Text>
      <Text style={s.cTaux}>{pct(taux)}</Text>
      <Text style={s.cMont}>{money(l.montant)}</Text>
    </View>
  )
}

function CertificatDocument({ c, projet }: { c: Certificat; projet: boolean }) {
  const { invoice, auteur, identite } = c
  const societe = societeDe(invoice.brand)
  const brut = auteur.brutTotal
  const annee = (invoice.paid_at ?? '').slice(0, 4)
  const versement = invoice.paid_at!
  const aujourdHui = new Date().toISOString()
  const faitLe = aujourdHui > versement ? aujourdHui : versement
  const total = arrondi(auteur.precompte.reduce((t, l) => t + l.montant, 0))
  const m4 = auteur.modele === 4
  const m3 = auteur.modele === 3
  const sansPrecompte = m3 || m4
  const etatDeplafonnee = sansPrecompte ? 0 : arrondi(brut * 0.004)
  const etatPlafonnee = sansPrecompte ? 0 : arrondi(Math.min(brut, auteur.plafond.montant) * 0.0075)
  const titre = sansPrecompte ? `ATTESTATION DE RÉMUNÉRATION – DROITS D’AUTEUR ${annee}` : `CERTIFICATION DE PRÉCOMPTE ${annee}`

  return (
    <Document title={`${titre} – ${identite.nom}`} author={societe.name.toUpperCase()}>
      <Page size="A4" style={s.page}>
        <Text style={s.titre}>{titre}</Text>
        <Text style={s.sousTitre}>
          {m4
            ? 'Artiste-auteur affilié(e) à un régime de sécurité sociale étranger (formulaire A1) – sans précompte'
            : m3
              ? 'Artiste-auteur résident(e) fiscal(e) à l’étranger – sans précompte (annexe Urssaf « Résidents Fiscaux Etranger »)'
              : 'Établie par le diffuseur et remise à l’artiste-auteur'}
        </Text>
        <Text style={s.refs}>{REFERENCES}</Text>
        {projet && c.ecart && (
          <Text style={s.projet}>
            PROJET – NE PAS REMETTRE : la note a été réglée {money(c.ecart.netVerse)} net, la certification atteste{' '}
            {money(c.netCertifie)}. Écart de {money(c.ecart.difference)} à régulariser avant de la remettre.
          </Text>
        )}

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Artiste-auteur</Text>
          <Info label="Nom et prénom(s)" value={identite.nom} />
          <Info label="N° de sécurité sociale (NIR)" value={identite.nir} />
          <Info label="Adresse" value={identite.adresse} />
          <Info label="Activité ayant donné lieu à la rémunération" value="Diffusion d’œuvre pédagogique" />
          {auteur.modele === 3 && (
            <Info
              label="Situation"
              value={`Artiste-auteur résident(e) fiscal(e) à l’étranger${auteur.paysResidence ? ` (${auteur.paysResidence})` : ''} – aucun précompte, brut = net`}
            />
          )}
          {m4 && (
            <Info
              label="Situation"
              value={`Formulaire A1 n° ${auteur.a1.numero ?? '—'}${auteur.a1.emetteur ? ` délivré par ${auteur.a1.emetteur}` : ''}, valable du ${formatDate(auteur.a1.debut)} au ${formatDate(auteur.a1.fin)}`}
            />
          )}
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Diffuseur</Text>
          <Info label="Raison sociale" value={societe.name.toUpperCase()} />
          <Info label="Adresse" value={`${societe.address}, ${societe.postalCode} ${societe.city}`} />
          <Info label="SIRET" value={societe.siret?.replace(/^(\d{3})(\d{3})(\d{3})(\d{5})$/, '$1 $2 $3 $4')} />
          <Info label="Code APE" value={DIFFUSEUR_APE} />
          <Info label="Organisme destinataire des cotisations" value={URSSAF} />
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Renseignements concernant la note de cession de droits n° {invoice.number}</Text>
          <View style={s.tete}>
            <Text style={[s.cLib, s.gras]}>Ligne</Text>
            <Text style={[s.cAss, s.gras]}>Assiette</Text>
            <Text style={[s.cTaux, s.gras]}>Taux</Text>
            <Text style={[s.cMont, s.gras]}>Montant</Text>
          </View>
          <View style={s.rangFort}>
            <Text style={[s.cLib, s.gras]}>Montant de la rémunération brute hors TVA</Text>
            <Text style={s.cAss} />
            <Text style={s.cTaux} />
            <Text style={[s.cMont, s.gras]}>{money(brut)}</Text>
          </View>
          {auteur.precompte.map((l) => (
            <LignePrec key={l.libelle} l={l} brut={brut} />
          ))}
          {m3 && (
            <View style={s.rang}>
              <Text style={s.cLib}>Aucun précompte – artiste-auteur résident(e) fiscal(e) à l’étranger</Text>
              <Text style={s.cAss}>–</Text>
              <Text style={s.cTaux}>–</Text>
              <Text style={s.cMont}>{money(0)}</Text>
            </View>
          )}
          <View style={s.rangFort}>
            <Text style={[s.cLib, s.gras]}>Total des cotisations précomptées</Text>
            <Text style={s.cAss} />
            <Text style={s.cTaux} />
            <Text style={[s.cMont, s.gras]}>{money(total)}</Text>
          </View>
          <View style={s.rangFort}>
            <Text style={[s.cLib, s.gras]}>Rémunération brute HT minorée du total précompté</Text>
            <Text style={s.cAss} />
            <Text style={s.cTaux} />
            <Text style={[s.cMont, s.gras]}>{money(c.netCertifie)}</Text>
          </View>
          {auteur.plafondAtteint && (
            <Text style={s.note}>
              Plafond annuel {auteur.plafond.annee} ({money(auteur.plafond.montant)}) atteint : la vieillesse plafonnée ne porte que sur la part du brut sous le plafond.
            </Text>
          )}
          {m3 && <Text style={s.note}>{MENTION_M3}</Text>}
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Montants pris en charge par l’État (pour information, non déduits)</Text>
          {sansPrecompte ? (
            <View style={s.rang}>
              <Text style={s.cLib}>Néant – aucune cotisation française due</Text>
              <Text style={s.cMont}>{money(0)}</Text>
            </View>
          ) : (
            <>
              <View style={s.rang}>
                <Text style={s.cLib}>Vieillesse déplafonnée prise en charge par l’État</Text>
                <Text style={s.cAss}>{money(brut)}</Text>
                <Text style={s.cTaux}>0,40 %</Text>
                <Text style={s.cMont}>{money(etatDeplafonnee)}</Text>
              </View>
              <View style={s.rang}>
                <Text style={s.cLib}>Part de la vieillesse plafonnée prise en charge par l’État (dans la limite du plafond annuel)</Text>
                <Text style={s.cAss}>{money(Math.min(brut, auteur.plafond.montant))}</Text>
                <Text style={s.cTaux}>0,75 %</Text>
                <Text style={s.cMont}>{money(etatPlafonnee)}</Text>
              </View>
              <View style={s.rangFort}>
                <Text style={[s.cLib, s.gras]}>Total pris en charge par l’État</Text>
                <Text style={[s.cMont, s.gras]}>{money(arrondi(etatDeplafonnee + etatPlafonnee))}</Text>
              </View>
            </>
          )}
        </View>

        <View style={s.net}>
          <Text style={s.netTexte}>Montant de la rémunération nette hors TVA versée à l’artiste-auteur</Text>
          <Text style={s.netTexte}>{money(c.netCertifie)}</Text>
        </View>

        <View style={s.bloc}>
          <Info label="Date du versement" value={formatDate(versement)} />
          <Info label="Fait à Paris, le" value={formatDate(faitLe)} />
        </View>
        <View style={s.signature}>
          <View>
            <Text>« Je certifie sur l’honneur l’exactitude de ces mentions. »</Text>
            <Text style={{ marginTop: 3 }}>Pour {societe.name.toUpperCase()}, le diffuseur</Text>
          </View>
          <View>
            <Text style={{ color: '#6b6585' }}>Signature et cachet</Text>
            <View style={s.cadreSignature} />
          </View>
        </View>

        <Text style={s.note}>
          {m4
            ? 'Vous relevez de la sécurité sociale d’un autre État (formulaire A1) : aucune cotisation ni contribution sociale française n’est prélevée sur votre rémunération. Il vous appartient de la déclarer auprès des organismes de votre pays.'
            : 'Lorsque vous percevez des rémunérations artistiques (droits d’auteur, cessions…), vos diffuseurs prélèvent les cotisations sociales lors du paiement et les reversent à l’Urssaf Limousin. Ce prélèvement, appelé « précompte », est obligatoire, sauf si vous disposez d’une dispense de précompte délivrée par l’Urssaf. La certification de précompte, originale et signée du diffuseur, est un justificatif à conserver : elle permet de justifier du paiement effectif des cotisations auprès de l’Urssaf Limousin, qui peut vous la réclamer.'}
        </Text>

        <Text style={s.pied} fixed>
          {societe.name.toUpperCase()} – {societe.address}, {societe.postalCode} {societe.city} – Certification relative à la note n° {invoice.number} – Medibox conserve un double de ce document.
        </Text>
      </Page>
    </Document>
  )
}

/** Rend le PDF. `projet` : l'admin peut voir une certification dont la note a un écart, marquée « projet ». */
export async function renderCertificat(c: Certificat, projet: boolean): Promise<Buffer> {
  return renderToBuffer(<CertificatDocument c={c} projet={projet} />)
}
