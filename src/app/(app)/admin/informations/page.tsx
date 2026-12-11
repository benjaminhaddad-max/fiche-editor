import { Lock } from 'lucide-react'
import { Card, PageHeader } from '@/components/ui/Page'
import { requireRole } from '@/lib/auth'
import { coffreOuvert } from '@/lib/coffre'
import { CoffreForm } from '@/components/admin/CoffreForm'
import { verrouiller } from './actions'

export const dynamic = 'force-dynamic'

interface Regle {
  titre: string
  date: string
  regle: React.ReactNode
  pourquoi: React.ReactNode
  sources: string[]
}

const REGLES: Regle[] = [
  {
    titre: '1. Calcul des notes, régime France (modèle 2)',
    date: '11/12/2026',
    regle: (
      <>
        On part du net versé à l’auteur et on remonte le brut : <b>brut = net ÷ 0,8397</b>. Le précompte est de{' '}
        <b>16,03 %</b> du brut : vieillesse plafonnée 6,15 %, CSG 9,20 % et CRDS 0,50 % sur 98,25 % du brut,
        formation 0,35 %. La contribution diffuseur de <b>1,10 %</b> (1,00 % + 0,10 % formation) reste à la charge
        de Medibox, elle n’est pas déduite du net.
      </>
    ),
    pourquoi: (
      <>
        Les relevés d’origine de janvier à mars 2026 retenaient 20 % du HT (net = 80 % du HT, ex. Pubert : 233,25 €
        HT, 186,60 € versés), au-dessus du taux légal. Le taux à 20 % venait d’un ancien forfait repris tel quel des
        relevés ; il a été corrigé dans Medibox Invoice en novembre 2026.
      </>
    ),
    sources: [
      'Art. R382-27 du Code de la sécurité sociale (précompte artistes-auteurs)',
      'Urssaf artistes-auteurs, taux 2026',
      'Échanges de Nolwenn avec Benjamin Meghira (expert-comptable), 10/12/2026',
    ],
  },
  {
    titre: '2. Auteurs résidents fiscaux à l’étranger (modèle 3)',
    date: '11/12/2026',
    regle: (
      <>
        <b>Aucun précompte : brut = net.</b> Seule la contribution diffuseur de 1,10 % est due, à la charge de
        Medibox. Déclaration dans l’annexe Urssaf « Artistes-Auteurs Résidents Fiscaux Etranger », qui ne calcule
        aucun précompte et où le NIR n’est pas obligatoire. Cas actuel : Aurore Gay (Pays-Bas).
      </>
    ),
    pourquoi: (
      <>
        Du 20/11 au 11/12/2026, Medibox Invoice retenait <b>6,5 %</b> pour ce cas : vieillesse plafonnée 6,15 % +
        formation 0,35 %, en retirant la CSG et la CRDS (non dues par un non-résident) mais en supposant l’auteur
        encore affilié au régime français de retraite. C’était une règle provisoire, en attente d’une confirmation
        écrite de l’Urssaf Limousin jamais reçue, et l’expert-comptable ne l’avait pas validée (sources
        divergentes). Le formulaire Urssaf et la page « Diffuseur d’œuvres » donnent la règle sans précompte : le
        précompte ne s’applique pas à un auteur qui déclare ses revenus à l’étranger, mais la rémunération doit être
        déclarée.
      </>
    ),
    sources: [
      'urssaf.fr, page « Diffuseur d’œuvres » (artistes-auteurs)',
      'Espace diffuseur Urssaf : type d’annexe « Artistes-Auteurs Résidents Fiscaux Etranger »',
      'Validation de Nolwenn, 11/12/2026',
    ],
  },
  {
    titre: '3. Libellés « Nature de l’activité » (Urssaf)',
    date: '11/12/2026',
    regle: (
      <>
        Le champ Urssaf est une liste fermée : on prend le libellé le plus proche, légalement, de ce que la personne
        a vraiment fait, et la description reprend son relevé (on n’invente jamais une création).
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>
            Tuteurs, création de fiches, QCM, schémas, supports de cours → « Droits d’auteurs hors droits versés par
            un organisme de gestion collective ».
          </li>
          <li>
            Prise de notes, mise à jour (actualisation) de cours → « Participation/développement/mise en forme de
            l’œuvre d’un autre artiste-auteur sans acte de création originale » <i>(à confirmer avec Nolwenn)</i>.
          </li>
          <li>
            Coachs → intitulé « Référent pédagogique – suivi pédagogique et méthodologique des étudiants », avec
            l’option « Droits d’auteurs hors droits versés par un organisme de gestion collective » (provisoire).
          </li>
        </ul>
        Ces libellés s’affichent sur la page Droits d’auteur et dans l’export CSV.
      </>
    ),
    pourquoi: <>Déclarer chaque activité sous la nature la plus juste, pour tenir en cas de contrôle.</>,
    sources: ['Liste « Nature de l’activité » de l’espace diffuseur Urssaf', 'Correspondances validées par Nolwenn, 11/12/2026'],
  },
  {
    titre: '4. Régularisation du précompte retenu à 20 % (option b)',
    date: '10-11/12/2026',
    regle: (
      <>
        On déclare le <b>HT d’origine</b> comme brut et on reverse à chaque auteur la différence : HT × 3,97 %
        (= HT × (1 − 16,03 %) − net versé). T1 2026 : 4 534 € de HT, 3 627,20 € versés, <b>180,00 €</b> dus aux
        auteurs et ≈ <b>36,80 €</b> de cotisations en plus. Meïmouna Aarab (note payée le 03/12, HT 977,78 €) :
        38,83 €. T2 et T3 : même formule sur les relevés. Aurore Gay : à vérifier dans Qonto (117 € si elle a été
        payée à 6,5 %).
        <p className="mt-2">
          Échelonnement (consigne de Ben : « échelonner au max, le moins cher possible, dans les clous ») : le
          complément est ajouté à la prochaine note de chaque auteur actif (virement unique pour ceux qui ne
          travaillent plus avec Medibox) ; les cotisations sont payées trimestre par trimestre, au fil des
          déclarations T1, T2, T3 ; pour une échéance déjà dépassée, régularisation spontanée avec demande de remise
          des majorations par l’expert-comptable. Rien n’est envoyé aux auteurs sans l’accord de Ben.
        </p>
      </>
    ),
    pourquoi: (
      <>
        L’option (a) (garder le net versé et déclarer un brut recalculé) revenait à déclarer moins que le montant
        convenu : fragile en cas de contrôle. L’option (b) remet tout aux normes pour un coût modeste.
      </>
    ),
    sources: [
      'Messages de Nolwenn (10/12/2026) et réponse de Ben',
      'docs/droits-auteur/regularisation-precompte-20.md (détail du calcul)',
    ],
  },
]

const POINTS_OUVERTS = [
  'Aurore Gay : certificat de résidence fiscale (Cerfa 5000) aux Pays-Bas, demandé depuis plus d’un mois.',
  'Autorisations des représentants légaux pour la mineure rémunérée en droits d’auteur.',
  'Coaching rémunéré en droits d’auteur : solution provisoire, à revoir pour l’année 2027-2028.',
  'Libellé « Participation… sans acte de création originale » pour la prise de notes et la mise à jour de cours : à confirmer avec Nolwenn.',
  'Cours / ED : toujours « à valider par le comptable » (non classés dans une nature Urssaf).',
]

/**
 * Onglet « Informations » : l’historique des règles droits d’auteur et le
 * pourquoi de chaque choix (demande de Nolwenn, 11/12/2026). Confidentiel :
 * réservé aux admins ET protégé par un mot de passe remis à Nolwenn.
 */
export default async function InformationsPage() {
  const user = await requireRole('admin')
  const ouvert = await coffreOuvert('informations', user.id)

  if (!ouvert) {
    return (
      <>
        <PageHeader title="Informations" description="Règles droits d’auteur et historique des décisions. Accès protégé." />
        <Card className="p-6">
          <p className="mb-4 flex items-center gap-2 text-sm text-ink-soft">
            <Lock size={14} /> Cette page est confidentielle. Saisissez le mot de passe pour l’ouvrir.
          </p>
          <CoffreForm />
        </Card>
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Informations"
        description="Les règles droits d’auteur de Medibox Invoice, la date de chaque décision, le pourquoi et les sources. Validé par Nolwenn."
        actions={
          <form action={verrouiller}>
            <button className="inline-flex items-center gap-2 rounded-lg border border-cream/30 px-3 py-1.5 text-sm text-cream">
              <Lock size={14} /> Verrouiller
            </button>
          </form>
        }
      />
      <div className="space-y-5">
        {REGLES.map((r) => (
          <Card key={r.titre} className="p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold text-navy">{r.titre}</h2>
              <span className="text-xs text-ink-soft">Décision du {r.date}</span>
            </div>
            <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-gold-dark">Règle</h3>
            <div className="mt-1 text-sm leading-relaxed">{r.regle}</div>
            <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-gold-dark">Pourquoi</h3>
            <div className="mt-1 text-sm leading-relaxed">{r.pourquoi}</div>
            <h3 className="mt-4 text-xs font-bold uppercase tracking-wider text-gold-dark">Sources</h3>
            <ul className="mt-1 list-disc pl-5 text-sm text-ink-soft">
              {r.sources.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </Card>
        ))}
        <Card className="p-6">
          <h2 className="text-lg font-semibold text-navy">Points ouverts</h2>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
            {POINTS_OUVERTS.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  )
}
