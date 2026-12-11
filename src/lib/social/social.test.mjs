import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Lancement : npm test. Node 20 ne lit pas le TypeScript : on transpile les
// modules et on recâble leurs imports entre eux.
const urls = {}
function charger(chemin, remplacements = {}) {
  let src = readFileSync(new URL(chemin, import.meta.url), 'utf8')
  for (const [de, vers] of Object.entries(remplacements)) src = src.replaceAll(`'${de}'`, `'${vers}'`)
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}
urls.cycle = charger('../cycle.ts')
urls.types = charger('./types.ts')
urls.calendrier = charger('./calendrier.ts', { '@/lib/cycle': urls.cycle })
urls.jours = charger('./jours.ts', { '@/lib/cycle': urls.cycle })
urls.saisie = charger('./saisie.ts', { './types': urls.types, './jours': urls.jours })
urls.fichier = charger('./fichier.ts')
urls.brut = charger('./brut.ts')

const cal = await import(urls.calendrier)
const sa = await import(urls.saisie)
const fi = await import(urls.fichier)
const jo = await import(urls.jours)
const br = await import(urls.brut)
const C = cal.CALENDRIER_DEFAUT

test('fixes de novembre 2026 : le 25 est un mercredi, rien ne bouge', () => {
  const e = Object.fromEntries(cal.etapesFixes('2026-11', C).map((x) => [x.cle, `${x.date} ${x.heure}`]))
  assert.equal(e.ouverture, '2026-11-25 8')
  assert.equal(e.relance, '2026-11-25 18')
  assert.equal(e.derniere_relance, '2026-11-26 12')
  assert.equal(e.cloture, '2026-11-26 24')
  assert.equal(e.envoi, '2026-11-27 12')
  assert.equal(e.versement, '2026-11-30 12')
})

test('un week-end avance au jour ouvré précédent', () => {
  // 25 avril 2026 est un samedi : ouverture le vendredi 24.
  assert.equal(cal.jourDuMois('2026-04', 25), '2026-04-24')
  // 30 août 2026 est un dimanche : versement le vendredi 28.
  assert.equal(cal.jourDuMois('2026-08', 30), '2026-08-28')
  // Février : le 30 devient le dernier jour (samedi 28/02/2026), donc le vendredi 27.
  assert.equal(cal.jourDuMois('2026-02', 30), '2026-02-27')
})

test('un jour férié avance aussi : le 1er novembre 2026 (dimanche) et le 11', () => {
  assert.equal(cal.jourDuMois('2026-11', 1), '2026-10-30')
  assert.equal(cal.jourDuMois('2026-11', 11), '2026-11-10')
})

test('vacataires de novembre 2026 : exactement le calendrier des fixes (validation 27/11 9 h, envoi 27/11 midi, versement 30/11)', () => {
  const v = Object.fromEntries(cal.etapes('vacataires', '2026-11', C).map((x) => [x.cle, `${x.date} ${x.heure}`]))
  const f = Object.fromEntries(cal.etapes('fixes', '2026-11', C).map((x) => [x.cle, `${x.date} ${x.heure}`]))
  assert.deepEqual(v, f)
  assert.equal(v.ouverture, '2026-11-25 8')
  assert.equal(v.derniere_relance, '2026-11-26 12')
  assert.equal(v.cloture, '2026-11-26 24')
  assert.equal(v.validation, '2026-11-27 9')
  assert.equal(v.envoi, '2026-11-27 12')
  assert.equal(v.limite, '2026-11-27 24')
  assert.equal(v.versement, '2026-11-30 12')
})

test('un ancien réglage « vacataires » décalé est ignoré', () => {
  const c = cal.completerCalendrier({ vacataires: { cloture: { jour: 1, heure: 12 }, envoi: { jour: 2, heure: 9 } } })
  assert.equal(c.vacataires, undefined)
  const v = Object.fromEntries(cal.etapes('vacataires', '2026-11', c).map((x) => [x.cle, x.date]))
  assert.equal(v.envoi, '2026-11-27')
  assert.equal(v.versement, '2026-11-30')
})

test('la limite Net Paye avance au jour ouvré précédent si le 28 tombe un week-end (28/11/2026 → vendredi 27)', () => {
  const f = Object.fromEntries(cal.etapes('fixes', '2026-11', C).map((x) => [x.cle, x.date]))
  assert.equal(f.limite, '2026-11-27')
})

test('le mois à saisir suit la clôture, vacataires compris', () => {
  for (const g of ['fixes', 'vacataires']) {
    assert.equal(cal.moisASaisir(g, C, new Date('2026-11-26T22:00:00Z')), '2026-11')
    assert.equal(cal.moisASaisir(g, C, new Date('2026-11-26T23:30:00Z')), '2026-12')
    assert.equal(cal.saisieOuverte(g, '2026-11', C, new Date('2026-11-26T22:30:00Z')), true)
    assert.equal(cal.saisieOuverte(g, '2026-11', C, new Date('2026-11-27T08:00:00Z')), false)
  }
})

test('demain 25/11/2026 8 h : la demande part, pour les fixes comme pour les vacataires', () => {
  for (const g of ['fixes', 'vacataires']) {
    const o = cal.etapes(g, '2026-11', C).find((x) => x.cle === 'ouverture')
    assert.equal(o.date, '2026-11-25')
    assert.equal(o.heure, 8)
    assert.ok(cal.repere('2026-11-25', 8) >= cal.repere(o.date, o.heure))
  }
})

test('les réglages partiels gardent le reste par défaut', () => {
  const c = cal.completerCalendrier({ fixes: { versement: 29 } })
  assert.equal(c.fixes.versement, 29)
  assert.equal(c.fixes.ouverture.jour, 25)
})

const SAL = { providerId: 'p', userId: null, nom: 'Sofia Klai', email: null, telephone: null, profil: 'alternant', matricule: '00063', entree: null, sortie: null }
const CODES = { conges_payes: '300', sans_solde: '632', arret_maladie: '100', heures_sup: '', transport: '', mutuelle_dispense: '', mutuelle_changement: '', net_vacataire: '', heures_vacataire: '', quantite_vacataire: 'Q', taux_brut_vacataire: 'T' }

test('contrôles : changement de transport sans justificatif ni date, matricule', () => {
  const x = sa.lireSaisie({ status: 'a_valider', submitted_at: 'x', transport: true, transport_changement: 'nouvel_abonnement', transport_amount: 350 }, '2026-11')
  const codes = sa.controler(SAL, x, 0).map((a) => a.code)
  assert.deepEqual(codes.sort(), ['justif_transport', 'transport_date'])
  const fin = sa.lireSaisie({ status: 'a_valider', submitted_at: 'x', transport: true, transport_changement: 'fin_abonnement', transport_date: '2026-11-30', transport_document: 'd' }, '2026-11')
  assert.deepEqual(sa.controler(SAL, fin, 0).filter((a) => a.code.includes('transport')), [])
  assert.deepEqual(sa.controler({ ...SAL, matricule: null }, sa.lireSaisie(null, '2026-11'), 0).map((a) => a.code), ['matricule'])
  assert.ok(sa.controler({ ...SAL, profil: 'vacataire' }, sa.lireSaisie({ status: 'a_valider', submitted_at: 'x' }, '2026-11'), 0).some((a) => a.code === 'sans_mission'))
})

test('export Silae : 50 % du transport, CP avec dates, codes manquants vides et signalés', () => {
  const x = sa.lireSaisie(
    {
      status: 'valide', submitted_at: 'x', transport: true, transport_amount: 90.8,
      paid_leave_days: 2, paid_leave_start: '2026-11-12', paid_leave_end: '2026-11-13',
      overtime_hours: 3, overtime_lines: [{ heures: 3, du: '2026-11-04', au: '2026-11-04', motif: 'JPO', validees_par: 'Ilan Benhamou' }],
    },
    '2026-11'
  )
  const l = sa.lignesSilae(SAL, x, 0, CODES, { transport: true })
  assert.deepEqual(l.map((y) => [y.variable, y.code, y.valeur]), [
    ['conges_payes', '300', 2],
    ['heures_sup', '', 3],
    ['transport', '', 45.4],
  ])
  const csv = sa.csvSilae(l)
  assert.match(csv, /^Matricule;Code;Valeur;Date début;Date fin\r\n00063;300;2;12\/11\/2026;13\/11\/2026\r\n/)
  assert.match(csv, /00063;;45,4;01\/11\/2026;30\/11\/2026/)
  assert.deepEqual(sa.codesManquants(l).map((m) => m.variable), ['heures_sup', 'transport'])
})

test('transport : récapitulatif des seuls changements, montant total sans division par 2', () => {
  const x = sa.lireSaisie({ status: 'valide', submitted_at: 'x', transport: true, transport_changement: 'changement_tarif', transport_date: '2026-12-01', transport_amount: 90.8 }, '2026-12')
  assert.equal(sa.lignesSilae(SAL, x, 0, CODES).length, 0)
  const ancien = sa.lireSaisie({ status: 'valide', submitted_at: 'x', transport: true, transport_amount: 90.8 }, '2026-12')
  const r = sa.recapTransport([{ salarie: SAL, saisie: x }, { salarie: { ...SAL, nom: 'Autre' }, saisie: ancien }])
  assert.deepEqual(r.map((y) => [y.changement, y.date, y.montant]), [['Changement de tarif', '2026-12-01', 90.8]])
  assert.match(sa.csvRecapTransport(r), /^Matricule;Salarié;Type de changement;Date;Montant total réglé \(€\)\r\n00063;Sofia Klai;Changement de tarif;01\/12\/2026;90,80\r\n$/)
})

test('transport : « Non » et abonnement annuel ne déclenchent aucune anomalie, ni récap', () => {
  for (const extra of [{ transport: false }, { transport: false, transport_annuel: true }]) {
    const x = sa.lireSaisie({ status: 'a_valider', submitted_at: 'x', ...extra }, '2026-11')
    assert.deepEqual(sa.controler(SAL, x, 0).filter((a) => a.code.includes('transport')), [])
    assert.equal(sa.recapTransport([{ salarie: SAL, saisie: x }]).length, 0)
  }
  assert.equal(sa.lireSaisie({ transport_annuel: true }, '2026-11').transport_annuel, true)
})

test('vacataire : le net des missions part en net, jamais de brut', () => {
  const x = sa.lireSaisie({ status: 'valide', submitted_at: 'x', nothing_to_report: true }, '2026-10')
  const l = sa.lignesSilae({ ...SAL, profil: 'vacataire' }, x, 412.5, CODES, { heures: 6.5 })
  assert.deepEqual(l.map((y) => [y.variable, y.valeur]), [['net_vacataire', 412.5], ['heures_vacataire', 6.5]])
})

test('vacataire sans mission : une ligne explicite à 0, sinon Silae reprend le mois précédent', () => {
  const x = sa.lireSaisie({ status: 'valide', submitted_at: 'x', nothing_to_report: true }, '2026-12')
  const l = sa.lignesSilae({ ...SAL, profil: 'vacataire' }, x, 0, CODES)
  assert.deepEqual(l.map((y) => [y.variable, y.valeur]), [['net_vacataire', 0], ['heures_vacataire', 0]])
  assert.match(sa.csvSilae(l), /;0;01\/12\/2026;31\/12\/2026/)
})

// Novembre 2026 (Shirel, 08/12) : quantité × taux brut, calculés depuis le
// net de la plateforme, doivent le redonner au centime.
const M = (detail, quantity, total, heures = null) => ({ date: '2026-11-15', detail, quantity, total, heures })
const NOVEMBRE = {
  'Danial 1 222,13': [M('Régularisation', 1, 33.33), M('Révision', 1, 56), M('CB UPC', 5.5, 52.8, 5.5), M('IA', 1, 56), M('Salon', 1, 96), M('Poly', 1, 40), M('USPN', 1, 112), M('Demi USPN', 1, 56), M('JPO', 1, 120), M('Secrétariat', 5, 600)],
  'Régis 2 116': [M('Décompte', 1, 2116)],
  'Sarah 775': [M('Prép.', 3, 75, 3), M('Séance', 2, 100, 2), M('Séance', 4, 200, 4), M('Prép.', 3, 75, 3), M('Forum', 1, 25), M('Séance', 4, 200, 4), M('Séance', 2, 100, 2)],
  'Mhaude 40,80': [M('Surveillance CB', 4.25, 40.8, 4.25)],
}

test('brut depuis le net : chaque net de novembre retombe au centime, quel que soit le taux', () => {
  for (const taux of [20.82, 21.5, 22, 9.7, 0]) {
    for (const [qui, ms] of Object.entries(NOVEMBRE)) {
      const net = Math.round(ms.reduce((t, m) => t + m.total, 0) * 100) / 100
      const p = br.paireSilae(ms, net, taux)
      const brutSilae = Math.round(p.quantite * p.tauxBrut * 100) / 100
      assert.equal(brutSilae, p.brut, `${qui} à ${taux} % : quantité × taux`)
      assert.equal(br.netDepuisBrut(brutSilae, taux), net, `${qui} à ${taux} % : net`)
      const r = br.lignesReleve(ms, net, taux)
      assert.equal(Math.round(r.lignes.reduce((t, l) => t + l.brut, 0) * 100) / 100, p.brut, `${qui} : relevé`)
    }
  }
})

test('brut depuis le net : les heures servent de quantité quand toutes les missions en ont', () => {
  const p = br.paireSilae(NOVEMBRE['Mhaude 40,80'], 40.8, 20.82)
  assert.deepEqual([p.quantite, p.unite, p.tauxBrut, p.brut], [4.25, 'heure', 12.1247, 51.53])
  assert.equal(br.paireSilae(NOVEMBRE['Danial 1 222,13'], 1222.13, 20.82).unite, 'forfait')
  // Le taux du contrat de Mhaude (12,6295 € brut) redonne bien 10 € net à 20,82 %.
  assert.equal(br.netDepuisBrut(12.6295, 20.82), 10)
})

test('brut depuis le net : aucun écart sur des milliers de montants', () => {
  for (let t = 0; t < 60; t += 0.73) for (let c = 1; c < 500000; c += 197) assert.equal(br.netDepuisBrut(br.brutDepuisNet(c / 100, t), t), c / 100)
})

test('vacataire avec taux réglé : quantité et taux brut remplacent le net', () => {
  const x = sa.lireSaisie({ status: 'valide', submitted_at: 'x', nothing_to_report: true }, '2026-11')
  const paire = br.paireSilae(NOVEMBRE['Mhaude 40,80'], 40.8, 20.82)
  const l = sa.lignesSilae({ ...SAL, profil: 'vacataire' }, x, 40.8, CODES, { heures: 4.25, paire })
  assert.deepEqual(l.map((y) => [y.variable, y.code, y.valeur]), [['quantite_vacataire', 'Q', 4.25], ['taux_brut_vacataire', 'T', 12.1247], ['heures_vacataire', '', 4.25]])
  assert.match(sa.csvSilae(l), /;T;12,1247;/)
  const zero = sa.lignesSilae({ ...SAL, profil: 'vacataire' }, x, 0, CODES, { heures: 0, paire: br.paireSilae([], 0, 20.82) })
  assert.deepEqual(zero.map((y) => [y.variable, y.valeur]), [['quantite_vacataire', 0], ['taux_brut_vacataire', 0], ['heures_vacataire', 0]])
})

test('rien à signaler : aucune ligne pour un fixe', () => {
  const x = sa.lireSaisie({ status: 'valide', submitted_at: 'x', nothing_to_report: true }, '2026-11')
  assert.equal(sa.lignesSilae({ ...SAL, profil: 'fixe' }, x, 0, CODES).length, 0)
})

test('import : la liste « Personnel présent » de Silae (Matricule, Salarié)', () => {
  const table = fi.lireCsv('Personnel présent - Octobre 2026;\nMatricule;Salarié\n00057;AL-MGADMEE Danial\n00060;YAPO Sun, Mhaude\n')
  const { lignes } = fi.lignesImport(table)
  assert.deepEqual(lignes.map((l) => [l.matricule, l.nom]), [['00057', 'AL-MGADMEE Danial'], ['00060', 'YAPO Sun, Mhaude']])
  assert.ok(fi.memePersonne('AL-MGADMEE Danial', 'Danial Almgadmee'))
  assert.ok(fi.memePersonne('YAPO Sun, Mhaude', 'Mhaude Yapo'))
  assert.ok(fi.memePersonne('CORNET Samantha née OHANA', 'Samantha Cornet'))
  assert.ok(!fi.memePersonne('Mathilde', 'Mathilde Durand'))
  assert.ok(!fi.memePersonne('HADDAD Benjamin', 'Benjamin Cohen'))
})

test('import : un matricule numérique retrouve ses zéros, les colonnes facultatives sont lues', () => {
  const { lignes } = fi.lignesImport([
    ['Matricule', 'Nom', 'Prénom', 'Email', 'Type de contrat', 'Date d’entrée', 'Date de sortie'],
    [63, 'KLAI', 'Sofia', 'S@X.FR', 'Apprentissage', '01/09/2026', null],
  ])
  assert.deepEqual(lignes[0], { matricule: '00063', nom: 'KLAI Sofia', email: 's@x.fr', profil: 'alternant', entree: '2026-09-01', sortie: null })
})

test('jours de congé : ouvrés ou ouvrables, fériés exclus', () => {
  // vendredi 27 → lundi 30 novembre 2026
  assert.equal(jo.joursDeConge('2026-11-27', '2026-11-30', 'ouvres'), 2)
  assert.equal(jo.joursDeConge('2026-11-27', '2026-11-30', 'ouvrables'), 3)
  // 11 novembre 2026 (mercredi) férié
  assert.equal(jo.joursDeConge('2026-11-10', '2026-11-12', 'ouvres'), 2)
  assert.equal(jo.joursDeConge('2026-11-12', '2026-11-10', 'ouvres'), 0)
  assert.equal(jo.joursDeConge('2026-12-25', '2026-12-25'), 0)
})

test('périodes : recalcul, repli sur l’ancienne saisie, agrégat', () => {
  const ps = jo.lirePeriodes([{ du: '2026-11-02', au: '2026-11-03', jours: 99 }, { du: '2026-11-27', au: '2026-11-30' }])
  assert.deepEqual(ps.map((p) => p.jours), [2, 2])
  assert.deepEqual(jo.agregat(ps), { jours: 4, debut: '2026-11-02', fin: '2026-11-30' })
  assert.equal(jo.chevauchement(ps), false)
  assert.equal(jo.chevauchement([{ du: '2026-11-02', au: '2026-11-05', jours: 4 }, { du: '2026-11-05', au: '2026-11-06', jours: 2 }]), true)
  assert.deepEqual(jo.periodesDeLigne([], 3, '2026-11-02', '2026-11-04'), [{ du: '2026-11-02', au: '2026-11-04', jours: 3 }])
  assert.deepEqual(jo.periodesDeLigne([], 0, null, null), [])
})

test('durée en heures et minutes', () => {
  assert.equal(jo.formatHeures(0.5), '30 min')
  assert.equal(jo.formatHeures(1.5), '1 h 30')
  assert.equal(jo.formatHeures(2), '2 h')
})

// Dispense de mutuelle : signée une fois, redemandée un mois avant l'échéance.
const di = await import(charger('./dispense.ts'))

test('dispense : jamais signée, valable, à renouveler, échue', () => {
  assert.equal(di.etatDispense(null, '2026-11-26'), 'aucune')
  assert.equal(di.etatDispense({ echeance: null }, '2030-01-01'), 'valide')
  assert.equal(di.etatDispense({ echeance: '2027-03-31' }, '2027-02-27'), 'valide')
  assert.equal(di.dateDeRenouvellement('2027-03-31'), '2027-02-28')
  assert.equal(di.etatDispense({ echeance: '2027-03-31' }, '2027-02-28'), 'a_renouveler')
  assert.equal(di.etatDispense({ echeance: '2027-03-31' }, '2027-03-31'), 'a_renouveler')
  assert.equal(di.etatDispense({ echeance: '2027-03-31' }, '2027-04-01'), 'expiree')
  assert.equal(di.dateDeRenouvellement('2027-01-15'), '2026-12-15')
})

test('dispense : l’alerte ne sort que sans dispense valable', () => {
  const x = sa.lireSaisie({ status: 'a_valider', submitted_at: 'x', mutuelle: 'dispense' }, '2026-12')
  const codes = (etat) => sa.controler(SAL, x, 0, etat).map((a) => a.code)
  assert.deepEqual(codes('aucune'), ['justif_mutuelle'])
  assert.deepEqual(codes('expiree'), ['justif_mutuelle'])
  assert.deepEqual(codes('valide'), [])
  assert.deepEqual(codes('a_renouveler'), [])
  assert.deepEqual(codes(undefined), ['justif_mutuelle'])
})
