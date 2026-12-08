import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer'
import { formatDate, money } from '@/lib/format'
import type { LigneReleve, PaireSilae } from './brut'
import { UNITE_LABEL } from './brut'

/**
 * Le relevé mensuel d'un vacataire, à signer par lui et par l'école
 * (demande de Shirel, 08/12/2026). Il porte chaque mission avec son taux
 * brut unitaire, le brut du mois, la quantité × taux brut transmis à Net
 * Paye, et le net à payer : celui de la plateforme, inchangé.
 */
export interface DonneesReleve {
  societe: { name: string; address: string; postalCode: string; city: string; siret: string }
  mois: string
  salarie: { nom: string; matricule: string | null }
  tauxCotisations: number
  lignes: LigneReleve[]
  brut: number
  net: number
  paire: PaireSilae
  heures: { heures: number; sansHoraire: number }
}

const s = StyleSheet.create({
  page: { paddingTop: 36, paddingBottom: 48, paddingHorizontal: 40, fontSize: 8.5, fontFamily: 'Helvetica', color: '#1d1a2b' },
  titre: { fontSize: 15, fontFamily: 'Helvetica-Bold', textAlign: 'center' },
  sousTitre: { fontSize: 9, textAlign: 'center', marginTop: 3, color: '#4a4560' },
  bloc: { marginTop: 12 },
  blocTitre: { fontFamily: 'Helvetica-Bold', fontSize: 9, marginBottom: 4, paddingBottom: 2, borderBottomWidth: 1, borderBottomColor: '#5B3FD1' },
  info: { flexDirection: 'row', marginBottom: 2 },
  etiquette: { width: 190, color: '#4a4560' },
  valeur: { flex: 1, fontFamily: 'Helvetica-Bold' },
  tete: { flexDirection: 'row', backgroundColor: '#EFEAFE', paddingVertical: 4, paddingHorizontal: 4, fontFamily: 'Helvetica-Bold' },
  rang: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 4, borderBottomWidth: 0.5, borderBottomColor: '#E6E0FA' },
  rangFort: { flexDirection: 'row', paddingVertical: 4, paddingHorizontal: 4, backgroundColor: '#F6F3FF', fontFamily: 'Helvetica-Bold' },
  cDate: { width: 52 },
  cLib: { flex: 1, paddingRight: 6 },
  cQte: { width: 52, textAlign: 'right' },
  cTaux: { width: 62, textAlign: 'right' },
  cMont: { width: 62, textAlign: 'right' },
  net: { marginTop: 10, flexDirection: 'row', justifyContent: 'space-between', padding: 7, backgroundColor: '#2A1F5C' },
  netTexte: { color: '#ffffff', fontFamily: 'Helvetica-Bold', fontSize: 10 },
  note: { marginTop: 10, fontSize: 7.5, color: '#4a4560', lineHeight: 1.45 },
  signature: { marginTop: 18, flexDirection: 'row', justifyContent: 'space-between' },
  cadreSignature: { width: 230, height: 64, borderWidth: 0.5, borderColor: '#B9B0DA', marginTop: 4 },
  pied: { position: 'absolute', bottom: 22, left: 40, right: 40, textAlign: 'center', fontSize: 6.5, color: '#8B82A6' },
})

const nombre = (v: number, d = 2) => v.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d })
const taux4 = (v: number) => `${nombre(v, 4)} €`
const pct = (v: number) => `${nombre(v, 2)} %`

function Info({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <View style={s.info}>
      <Text style={s.etiquette}>{label}</Text>
      <Text style={s.valeur}>{value?.trim() ? value : '—'}</Text>
    </View>
  )
}

function ReleveDocument({ d }: { d: DonneesReleve }) {
  const quantite = d.paire.unite === 'forfait' ? `${nombre(d.paire.quantite)} forfait` : `${nombre(d.paire.quantite)} ${UNITE_LABEL[d.paire.unite]}`
  return (
    <Document title={`Relevé de vacations – ${d.salarie.nom} – ${d.mois}`} author={d.societe.name}>
      <Page size="A4" style={s.page}>
        <Text style={s.titre}>RELEVÉ MENSUEL DE VACATIONS</Text>
        <Text style={s.sousTitre}>{d.mois} – à signer par le vacataire et par l’employeur</Text>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Employeur</Text>
          <Info label="Raison sociale" value={d.societe.name} />
          <Info label="Adresse" value={[d.societe.address, `${d.societe.postalCode} ${d.societe.city}`.trim()].filter(Boolean).join(', ')} />
          <Info label="SIRET" value={d.societe.siret} />
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Vacataire</Text>
          <Info label="Nom et prénom" value={d.salarie.nom} />
          <Info label="Matricule" value={d.salarie.matricule} />
          <Info label="Heures effectuées dans le mois" value={`${nombre(d.heures.heures)} h${d.heures.sansHoraire ? ` (+ ${d.heures.sansHoraire} mission(s) au forfait sans horaire)` : ''}`} />
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Vacations du mois</Text>
          <View style={s.tete}>
            <Text style={s.cDate}>Date</Text>
            <Text style={s.cLib}>Mission</Text>
            <Text style={s.cQte}>Quantité</Text>
            <Text style={s.cTaux}>Taux brut</Text>
            <Text style={s.cMont}>Brut</Text>
            <Text style={s.cMont}>Net</Text>
          </View>
          {d.lignes.length ? (
            d.lignes.map((l, i) => (
              <View key={i} style={s.rang} wrap={false}>
                <Text style={s.cDate}>{formatDate(l.date)}</Text>
                <Text style={s.cLib}>{l.detail}</Text>
                <Text style={s.cQte}>{`${nombre(l.quantite)} ${l.unite}`}</Text>
                <Text style={s.cTaux}>{taux4(l.tauxBrut)}</Text>
                <Text style={s.cMont}>{money(l.brut)}</Text>
                <Text style={s.cMont}>{money(l.net)}</Text>
              </View>
            ))
          ) : (
            <View style={s.rang}>
              <Text style={s.cLib}>Aucune vacation ce mois-ci.</Text>
            </View>
          )}
          <View style={s.rangFort}>
            <Text style={s.cDate} />
            <Text style={s.cLib}>Total du mois</Text>
            <Text style={s.cQte} />
            <Text style={s.cTaux} />
            <Text style={s.cMont}>{money(d.brut)}</Text>
            <Text style={s.cMont}>{money(d.net)}</Text>
          </View>
        </View>

        <View style={s.bloc}>
          <Text style={s.blocTitre}>Transmis au gestionnaire de paie</Text>
          <Info label="Quantité" value={quantite} />
          <Info label="Taux brut unitaire" value={taux4(d.paire.tauxBrut)} />
          <Info label="Brut du mois (quantité × taux)" value={money(d.paire.brut)} />
          <Info label="Cotisations salariales retenues" value={pct(d.tauxCotisations)} />
        </View>

        <View style={s.net}>
          <Text style={s.netTexte}>NET À PAYER</Text>
          <Text style={s.netTexte}>{money(d.net)}</Text>
        </View>

        <Text style={s.note}>
          Le net à payer est le montant convenu pour chaque vacation, déduction faite de l’abattement prévu. Le brut en est
          déduit : brut × (1 − {pct(d.tauxCotisations)}) = net, au centime. Le taux brut de chaque ligne est arrondi au
          dix-millième ; le total brut fait foi.
        </Text>

        <View style={s.signature} wrap={false}>
          <View>
            <Text>Le vacataire (date et signature)</Text>
            <View style={s.cadreSignature} />
          </View>
          <View>
            <Text>Pour l’employeur (date, nom et signature)</Text>
            <View style={s.cadreSignature} />
          </View>
        </View>

        <Text style={s.pied} fixed>
          {d.societe.name} – relevé de vacations {d.mois} – {d.salarie.nom}
        </Text>
      </Page>
    </Document>
  )
}

export async function pdfReleve(d: DonneesReleve): Promise<Buffer> {
  return renderToBuffer(<ReleveDocument d={d} />)
}

export const nomFichierReleve = (d: Pick<DonneesReleve, 'salarie'>, mois: string) =>
  `releve-vacations-${mois}-${d.salarie.matricule ?? ''}-${d.salarie.nom}`.replace(/[^\w.-]+/g, '_') + '.pdf'
