/**
 * Le brut des vacataires, calculé À PARTIR du net qu'ils touchent.
 *
 * Shirel (08/12/2026) veut envoyer à Net Paye une quantité × un taux brut,
 * avec un relevé signé chaque mois. Ben : « on peut faire comme Shirel mais
 * faut que le montant soit le même ». Le net versé reste donc celui de la
 * plateforme (montant convenu moins l'abattement) : le brut s'en déduit,
 * jamais d'un taux de contrat qui donnerait un autre net.
 *
 * La conversion suit un seul taux de cotisations salariales, réglé dans
 * Espace Social → Paramètres : net = brut × (1 − taux). Ce taux, seuls Net
 * Paye et Silae le connaissent. Tant qu'il est vide, rien ne change : le
 * net part tel quel et Silae reconstitue le brut.
 *
 * Tous les calculs se font en entiers (centimes, dix-millièmes de taux) :
 * pas d'erreur d'arrondi des flottants, le net retombe au centime.
 */

export interface MissionBrut {
  date: string
  detail: string
  quantity: number
  /** Le net de la ligne (abattement retiré). */
  total: number
  heures: number | null
}

const cents = (e: number) => Math.round(e * 100)
const euros = (c: number) => c / 100

/** Le facteur net / brut, en millionièmes : 100 − taux, à quatre décimales. */
function facteur(tauxCotisations: number): number {
  return Math.round((100 - tauxCotisations) * 10000)
}

/** Le net (en centimes) que donne un brut (en centimes). */
function netDuBrut(brutC: number, k: number): number {
  return Math.round((brutC * k) / 1e6)
}

/** Le net que donne un brut, au centime, avec ce taux de cotisations. */
export function netDepuisBrut(brut: number, tauxCotisations: number): number {
  return euros(netDuBrut(cents(brut), facteur(tauxCotisations)))
}

/**
 * Le brut qui redonne exactement ce net. Le premier essai est le net
 * divisé par (1 − taux) ; on corrige d'un centime tant que le net ne
 * retombe pas juste (chaque centime de net a son brut, puisque 1 − taux < 1).
 */
export function brutDepuisNet(net: number, tauxCotisations: number): number {
  const n = cents(net)
  if (n === 0) return 0
  const k = facteur(tauxCotisations)
  if (k <= 0 || k > 1e6) throw new Error(`Taux de cotisations invalide : ${tauxCotisations}`)
  let b = Math.round((n * 1e6) / k)
  for (let i = 0; i < 100 && netDuBrut(b, k) !== n; i++) b += netDuBrut(b, k) < n ? 1 : -1
  // Plusieurs bruts peuvent donner ce net : on garde le plus petit.
  while (netDuBrut(b - 1, k) === n) b -= 1
  return euros(b)
}

export type UniteVacation = 'heure' | 'vacation' | 'forfait'
export const UNITE_LABEL: Record<UniteVacation, string> = {
  heure: 'heure(s)',
  vacation: 'vacation(s)',
  forfait: 'forfait du mois',
}

export interface PaireSilae {
  quantite: number
  unite: UniteVacation
  /** Taux brut unitaire, à quatre décimales. */
  tauxBrut: number
  /** quantité × taux brut, arrondi au centime : le brut du mois. */
  brut: number
  /** Le net que ce brut redonne : toujours le net de la plateforme. */
  net: number
}

/** Le taux (à quatre décimales) tel que quantité × taux tombe sur ce brut, s'il existe. */
function tauxPourQuantite(brut: number, quantite: number): number | null {
  const q = cents(quantite) // centièmes d'unité
  const b = cents(brut)
  if (q <= 0) return null
  // q/100 × R/10000 €  =  q × R / 1e4 centimes
  const prod = (R: number) => Math.round((q * R) / 1e4)
  const R0 = Math.round((b * 1e4) / q)
  for (let d = 0; d <= 50; d++) {
    for (const R of d ? [R0 - d, R0 + d] : [R0]) if (R > 0 && prod(R) === b) return R / 10000
  }
  return null
}

/**
 * La quantité et le taux brut d'un vacataire pour le mois : une seule paire,
 * celle que Silae multiplie.
 *
 * - toutes les missions ont des heures : quantité = les heures ;
 * - toutes au même prix unitaire : quantité = le nombre de vacations ;
 * - sinon : 1 forfait du mois au brut total.
 *
 * Le taux est ajusté au dix-millième pour que quantité × taux redonne le
 * brut au centime ; si c'est impossible, on passe au forfait.
 */
export function paireSilae(missions: MissionBrut[], net: number, tauxCotisations: number): PaireSilae {
  const brut = brutDepuisNet(net, tauxCotisations)
  const forfait = (): PaireSilae => ({ quantite: brut ? 1 : 0, unite: 'forfait', tauxBrut: brut, brut, net })
  if (!brut || !missions.length) return forfait()
  let quantite: number | null = null
  let unite: UniteVacation = 'forfait'
  if (missions.every((m) => m.heures != null && m.heures > 0)) {
    quantite = euros(missions.reduce((t, m) => t + cents(m.heures as number), 0))
    unite = 'heure'
  } else {
    const prix = new Set(missions.map((m) => (m.quantity ? cents(m.total / m.quantity) : -1)))
    if (prix.size === 1 && !prix.has(-1)) {
      quantite = euros(missions.reduce((t, m) => t + cents(m.quantity), 0))
      unite = 'vacation'
    }
  }
  if (quantite == null || quantite <= 0) return forfait()
  const taux = tauxPourQuantite(brut, quantite)
  if (taux == null) return forfait()
  return { quantite, unite, tauxBrut: taux, brut, net }
}

export interface LigneReleve {
  date: string
  detail: string
  quantite: number
  unite: string
  tauxBrut: number
  brut: number
  net: number
}

/**
 * Les lignes du relevé : chaque mission avec son taux brut unitaire et son
 * brut. Le dernier centime d'écart d'arrondi est porté sur la plus grosse
 * ligne, pour que la somme des bruts égale le brut du mois.
 */
export function lignesReleve(missions: MissionBrut[], net: number, tauxCotisations: number): { lignes: LigneReleve[]; brut: number } {
  const brut = brutDepuisNet(net, tauxCotisations)
  const lignes = missions.map((m) => {
    const b = brutDepuisNet(m.total, tauxCotisations)
    const q = m.heures != null && m.heures > 0 ? m.heures : m.quantity
    return {
      date: m.date,
      detail: m.detail,
      quantite: q,
      unite: m.heures != null && m.heures > 0 ? 'h' : q === 1 ? 'forfait' : 'unités',
      tauxBrut: q ? Math.round((b / q) * 10000) / 10000 : b,
      brut: b,
      net: m.total,
    }
  })
  const ecart = cents(brut) - lignes.reduce((t, l) => t + cents(l.brut), 0)
  if (ecart && lignes.length) {
    const i = lignes.reduce((best, l, j) => (l.brut > lignes[best].brut ? j : best), 0)
    lignes[i] = { ...lignes[i], brut: euros(cents(lignes[i].brut) + ecart) }
  }
  return { lignes, brut }
}
