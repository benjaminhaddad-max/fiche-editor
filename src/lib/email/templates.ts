import { formatDate, formatDateLong, money } from '@/lib/format'
import type { BillingCycle } from '@/lib/cycle'
import { activeBrandId } from '@/lib/brand/actif'
import { BRANDS, type BrandConfig, type BrandId } from '@/lib/brand'

// L'adresse réelle du déploiement, et non le siteUrl de la marque : les
// écoles qui n'ont pas encore leur domaine se connectent ici. Un lien vers
// un domaine qui n'existe pas enverrait leurs prestataires dans le vide.
const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? 'https://facturation.diploma-sante.fr'
const INVITATION_DAYS = Number(process.env.INVITATION_DAYS ?? 30)

/** Enveloppe HTML commune : sobre, lisible dans tous les clients mail. */
/**
 * Les teintes du message.
 *
 * Elles étaient écrites en dur, à la charte de Diploma : Nolwenn a reçu un
 * calendrier Medibox en bleu nuit et or. Une école qui ne déclare pas de
 * couleurs garde celles-là, donc rien ne bouge pour Diploma ni Linova.
 */
function teintes(m: BrandConfig) {
  const v = (nom: string, defaut: string) => m.ui?.[nom] ?? defaut
  return {
    encre: v('--color-navy', '#0e1e35'),
    accent: v('--color-gold-dark', '#a8892e'),
    filet: v('--color-line', '#e5ddc8'),
    fond: v('--color-cream', '#f7f4ee'),
    carte: v('--color-cream-muted', '#fbf8f1'),
  }
}

function layout(m: BrandConfig, title: string, body: string, cta?: { label: string; href: string }) {
  const t = teintes(m)
  return `<!doctype html>
<html lang="fr"><body style="margin:0;padding:0;background:${t.fond};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${t.fond};padding:32px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
             style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid ${t.filet};
                    font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;">
        <tr><td style="padding:24px 28px 0;">
          <p style="margin:0;font-size:13px;font-weight:600;color:${t.accent};letter-spacing:.3px;">${m.appTitle.toUpperCase()}</p>
          <h1 style="margin:8px 0 0;font-size:19px;line-height:1.35;color:${t.encre};">${title}</h1>
        </td></tr>
        <tr><td style="padding:16px 28px 4px;font-size:14px;line-height:1.65;color:#3b4c63;">
          ${body}
        </td></tr>
        ${
          cta
            ? `<tr><td style="padding:12px 28px 24px;">
                 <a href="${cta.href}" style="display:inline-block;background:${t.encre};color:#ffffff;
                    text-decoration:none;font-size:14px;font-weight:500;padding:11px 20px;border-radius:8px;">
                   ${cta.label}</a>
               </td></tr>`
            : '<tr><td style="height:16px"></td></tr>'
        }
        <tr><td style="padding:16px 28px 22px;border-top:1px solid ${t.filet};font-size:12px;color:#a89e8a;">
          ${m.company.name} — message automatique, merci de ne pas y répondre directement.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`
}

/**
 * Un renvoi de lien ne doit surtout pas porter le même objet que le
 * précédent : les messageries regroupent les objets identiques dans un seul
 * fil, et la personne rouvre alors le plus ancien — donc un lien mort. Les
 * relevés Brevo l'ont montré noir sur blanc : trois invitations le même jour,
 * seule la première ouverte. On date donc l'objet.
 */
function sujetInvitation(m: BrandConfig, renewed?: boolean): string {
  if (!renewed) return `Créez votre accès à ${m.appTitle}`
  const jour = new Intl.DateTimeFormat('fr-FR', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Europe/Paris',
  }).format(new Date())
  return `Votre nouveau lien ${m.appTitle} — ${jour}`
}

/** Dire explicitement que les anciens messages sont périmés. */
function avertissementRemplacement(renewed?: boolean): string {
  if (!renewed) return ''
  return `<p style="margin:0 0 12px;padding:10px 12px;background:#fdf7e6;border:1px solid #e5ddc8;
     border-radius:8px;font-size:13px;color:#6b5b2a;"><strong>Utilisez ce message-ci.</strong>
     Les liens des emails précédents ne fonctionnent plus.</p>`
}

/**
 * Les messages du mois, pour une marque donnée.
 *
 * C'est une fabrique et non un objet figé : le même déploiement sert
 * plusieurs écoles, et un email doit porter le nom de celle qui l'envoie.
 * Sans marque explicite — un envoi déclenché par le cron, par exemple —
 * on prend celle de la requête, puis celle du déploiement.
 */
export async function templates(brand?: BrandId) {
  const m = BRANDS[brand ?? (await activeBrandId())]
  const t = teintes(m)
  return {
  /**
   * Première prise de contact. Le message change selon le rôle : un
   * prestataire vient facturer, un manager vient contrôler. Leur envoyer le
   * même texte les perdrait tous les deux.
   */
  invitation: (p: { fullName: string; link: string; renewed?: boolean; paie?: boolean }) => ({
    subject: p.paie ? `Votre espace paie ${m.appTitle}${p.renewed ? ' — nouveau lien' : ''}` : sujetInvitation(m, p.renewed),
    html: layout(m,
      p.paie
        ? 'Votre espace paie est ouvert'
        : p.renewed ? 'Voici votre nouveau lien d’accès' : 'Votre espace de facturation est prêt',
      p.paie
        ? `<p style="margin:0 0 12px;">Bonjour ${p.fullName},</p>
       ${avertissementRemplacement(p.renewed)}
       <p style="margin:0 0 12px;">Vous êtes désormais rémunéré(e) en salaire par ${m.company.name} :
          vos éléments de paie se renseignent sur ${m.appTitle}, dans la rubrique
          <strong>Ma rémunération → Mes éléments de paie</strong>.</p>
       <p style="margin:0 0 12px;">C’est <strong>le même accès</strong> que pour vos prestations, avec la même
          adresse email : aucun nouveau compte à créer. Si vous n’avez plus votre mot de passe, le bouton
          ci-dessous vous permet d’en choisir un.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Ce lien est personnel, ne fonctionne
          qu'une fois, et reste valable ${INVITATION_DAYS} jours.</p>`
        : `<p style="margin:0 0 12px;">Bonjour ${p.fullName},</p>
       ${avertissementRemplacement(p.renewed)}
       <p style="margin:0 0 12px;">${m.company.name} met à votre disposition un espace pour
          suivre vos prestations et transmettre vos factures.</p>
       <p style="margin:0 0 12px;">Cliquez ci-dessous pour <strong>choisir votre mot de passe</strong>.
          Vous compléterez ensuite vos informations de facturation — raison sociale, SIRET,
          adresse et IBAN — nécessaires pour être réglé.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Ce lien est personnel, ne fonctionne
          qu'une fois, et reste valable ${INVITATION_DAYS} jours.</p>`,
      { label: p.renewed || p.paie ? 'Ouvrir mon espace' : 'Créer mon accès', href: p.link }
    ),
  }),

  invitationStaff: (p: {
    fullName: string
    link: string
    isAdmin: boolean
    renewed?: boolean
  }) => ({
    subject: sujetInvitation(m, p.renewed),
    html: layout(m, 
      p.renewed
        ? 'Voici votre nouveau lien d’accès'
        : p.isAdmin
          ? 'Votre espace d’administration est prêt'
          : 'Votre espace de validation est prêt',
      `<p style="margin:0 0 12px;">Bonjour ${p.fullName},</p>
       ${avertissementRemplacement(p.renewed)}
       <p style="margin:0 0 12px;">${m.company.name} centralise désormais les prestations des
          intervenants et leur facturation sur une seule plateforme.</p>
       <p style="margin:0 0 12px;">${
         p.isAdmin
           ? 'Vous y validez les prestations, suivez les factures reçues et pilotez les contrats.'
           : 'Vous y retrouvez les prestations des intervenants que vous avez sollicités, pour les valider ou les refuser avant facturation.'
       }</p>
       <p style="margin:0 0 12px;">Cliquez ci-dessous pour <strong>choisir votre mot de passe</strong>.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Ce lien est personnel et ne fonctionne qu'une fois.</p>`,
      { label: p.renewed ? 'Ouvrir mon espace' : 'Créer mon accès', href: p.link }
    ),
  }),

  missionRejected: (p: {
    providerName: string
    detail: string
    reason: string
    by: string
  }) => ({
    subject: 'Une de vos prestations a été refusée',
    html: layout(m, 
      'Prestation à corriger',
      `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
       <p style="margin:0 0 12px;">La prestation suivante a été refusée par ${p.by} :</p>
       <p style="margin:0 0 12px;padding:12px 14px;background:${t.carte};border-radius:8px;
                 border-left:3px solid #ef4444;"><strong>${p.detail}</strong><br>
         <span style="color:#7d8c9e;">Motif : ${p.reason}</span></p>
       <p style="margin:0;">Corrigez-la depuis votre espace, puis renvoyez-la en validation.</p>`,
      { label: 'Corriger ma prestation', href: `${APP_URL}/missions` }
    ),
  }),

  /**
   * Validé ne veut pas dire facturable : la facture suit le bordereau, qui
   * part le 1er. Inviter à facturer avant menait à « aucune prestation à
   * facturer », l'email disant le contraire.
   */
  readyToInvoice: (p: {
    providerName: string
    count: number
    total: number
    /** Ces prestations sont-elles déjà portées par un bordereau ? */
    surBordereau: boolean
    /** Date d'envoi du bordereau du mois, quand il n'est pas encore parti. */
    statementDate: string
  }) => ({
    subject: p.surBordereau
      ? `${p.count} prestation${p.count > 1 ? 's' : ''} validée${p.count > 1 ? 's' : ''} — vous pouvez facturer`
      : `${p.count} prestation${p.count > 1 ? 's' : ''} validée${p.count > 1 ? 's' : ''}`,
    html: layout(m, 
      'Vos prestations sont validées',
      `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
       <p style="margin:0 0 12px;">${p.count} prestation${p.count > 1 ? 's ont' : ' a'} été validée${p.count > 1 ? 's' : ''},
          pour un total de <strong>${money(p.total)} HT</strong>.</p>
       ${
         p.surBordereau
           ? `<p style="margin:0 0 12px;">Rendez-vous dans votre espace pour établir votre facture :
          la plateforme peut la générer pour vous à partir de ces montants, ou vous pouvez
          déposer la vôtre si vous l'éditez avec votre propre outil.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Dans les deux cas, les montants sont ceux
          validés ci-dessus : vous n'avez rien à recalculer.</p>`
           : `<p style="margin:0 0 12px;">Rien à faire pour l'instant : votre bordereau du mois
          vous parviendra le ${formatDate(p.statementDate)}, avec toutes vos prestations validées
          réunies. C'est lui qui ouvre la facturation, pour que vous n'ayez qu'une facture à
          établir pour tout le mois.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Les montants validés ci-dessus sont
          définitifs : vous n'aurez rien à recalculer.</p>`
       }`,
      p.surBordereau
        ? { label: 'Établir ma facture', href: `${APP_URL}/factures/nouvelle` }
        : { label: 'Voir mes prestations', href: `${APP_URL}/missions` }
    ),
  }),

  invoiceReminder: (p: {
    providerName: string
    number: string
    total: number
    issueDate: string
  }) => ({
    subject: `Relance — il manque le PDF de votre facture ${p.number}`,
    html: layout(m, 
      'Votre facture attend son PDF',
      `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
       <p style="margin:0 0 12px;">Votre facture <strong>${p.number}</strong>
          (${money(p.total)}) a été créée le ${formatDate(p.issueDate)}
          mais vous n’avez pas encore déposé votre PDF.</p>
       <p style="margin:0;">Dès qu’il est déposé, la facture part automatiquement à ${m.company.name}
          et peut être mise en paiement.</p>`,
      { label: 'Déposer mon PDF', href: `${APP_URL}/factures` }
    ),
  }),

  /** Relance quand la facture se fait attendre et que l'échéance approche. */
  statementReminder: (p: {
    providerName: string
    total: number
    deadline: string
    joursRestants: number
  }) => ({
    subject:
      p.joursRestants > 0
        ? `Rappel — votre facture est attendue d’ici ${p.joursRestants} jour${p.joursRestants > 1 ? 's' : ''}`
        : 'Votre facture est attendue aujourd’hui',
    html: layout(m, 
      'Nous attendons votre facture',
      `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
       <p style="margin:0 0 12px;">Votre bordereau de <strong>${money(p.total)} HT</strong> est validé,
          mais nous n'avons pas encore reçu votre facture.</p>
       <p style="margin:0 0 12px;">Elle est attendue <strong>${
         p.joursRestants > 0 ? `avant le ${formatDate(p.deadline)}` : `aujourd'hui`
       }</strong>. Passé ce délai, le règlement bascule sur le cycle de paiement suivant.</p>
       <p style="margin:0;">Vous pouvez la générer en deux clics depuis votre espace, ou déposer la vôtre.</p>`,
      { label: 'Établir ma facture', href: `${APP_URL}/factures/nouvelle` }
    ),
  }),

  /**
   * Les factures validées que Pennylane refuse. Chaque matin tant qu'il en
   * reste : une facture bloquée ici n'est payée par personne, et rien
   * d'autre ne le dit.
   */
  facturesBloquees: (p: {
    adminName: string
    factures: { prestataire: string; number: string; total: number; motif: string; partie: boolean }[]
  }) => {
    const bloquees = p.factures.filter((f) => !f.partie)
    const total = bloquees.reduce((s, f) => s + f.total, 0)
    const n = bloquees.length
    return {
      subject:
        n > 0
          ? `${n} facture${n > 1 ? 's' : ''} validée${n > 1 ? 's' : ''} bloquée${n > 1 ? 's' : ''} avant Pennylane — ${money(total)} non payés`
          : `${p.factures.length} facture${p.factures.length > 1 ? 's' : ''} partie${p.factures.length > 1 ? 's' : ''} dans Pennylane à vérifier`,
      html: layout(m,
        'Factures à surveiller avant paiement',
        `<p style="margin:0 0 12px;">Bonjour ${p.adminName},</p>
         <p style="margin:0 0 12px;">Les factures marquées « bloquée » sont validées mais Pennylane ne les a pas
            reçues : elles ne seront pas payées tant que la cause n’est pas réglée. Les autres sont parties,
            avec un point à vérifier.</p>
         <ul style="margin:0 0 12px;padding-left:18px;">
           ${p.factures
             .map(
               (f) => `<li style="margin:0 0 8px;"><strong>${f.prestataire}</strong> · ${f.number} · ${money(f.total)} · ${f.partie ? 'à vérifier' : 'bloquée'}<br>
                 <span style="font-size:13px;color:#8a3b2e;">${f.motif}</span></li>`
             )
             .join('')}
         </ul>
         <p style="margin:0;">Une fois la cause réglée, elles repartent toutes seules le lendemain matin.</p>`,
        { label: 'Voir les factures bloquées', href: `${APP_URL}/validation` }
      ),
    }
  },

  invoiceReceived: (p: { adminName: string; providerName: string; number: string; total: number }) => ({
    subject: `Facture ${p.number} reçue — ${p.providerName}`,
    html: layout(m, 
      'Nouvelle facture à traiter',
      `<p style="margin:0 0 12px;">Bonjour ${p.adminName},</p>
       <p style="margin:0;">${p.providerName} a transmis la facture <strong>${p.number}</strong>
          pour <strong>${money(p.total)}</strong>.</p>`,
      { label: 'Ouvrir la facture', href: `${APP_URL}/admin/factures` }
    ),
  }),

  // ---------- Bons de mission ----------

  orderSent: (p: {
    providerName: string
    managerName: string
    title: string
    total: number
    start: string
    end: string
    conditions: string | null
    tarif: string
  }) => ({
    subject: `Bon de mission — ${p.title}`,
    html: layout(m, 
      'Une mission vous est proposée',
      `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
       <p style="margin:0 0 12px;">${p.managerName} vous propose la mission suivante :</p>
       <p style="margin:0 0 12px;padding:12px 14px;background:${t.carte};border-radius:8px;border-left:3px solid ${t.accent};">
         <strong>${p.title}</strong><br>
         du ${formatDate(p.start)} au ${formatDate(p.end)}<br>
         ${p.tarif} — <strong>${money(p.total)} HT</strong>
         ${p.conditions ? `<br><span style="color:#7d8c9e;">${p.conditions}</span>` : ''}
       </p>
       <p style="margin:0;">Acceptez-la ou refusez-la depuis votre espace. Une fois acceptée,
          elle sera ajoutée à vos prestations à la fin de la mission, sans rien ressaisir.</p>`,
      { label: 'Répondre', href: `${APP_URL}/missions?onglet=bons` }
    ),
  }),

  /** Un bon de mission pour quelqu'un qui n'a pas encore de compte. */
  orderInvitation: (p: {
    name: string
    managerName: string
    title: string
    total: number
    start: string
    end: string
    tarif: string
    conditions: string | null
    link: string
  }) => ({
    subject: `${p.managerName} vous propose une mission — ${p.title}`,
    html: layout(m, 
      'Une mission vous est proposée',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">${p.managerName}, de ${m.company.name}, vous propose la mission suivante :</p>
       <p style="margin:0 0 12px;padding:12px 14px;background:${t.carte};border-radius:8px;border-left:3px solid ${t.accent};">
         <strong>${p.title}</strong><br>
         du ${formatDate(p.start)} au ${formatDate(p.end)}<br>
         ${p.tarif} — <strong>${money(p.total)} HT</strong>
         ${p.conditions ? `<br><span style="color:#7d8c9e;">${p.conditions}</span>` : ''}
       </p>
       <p style="margin:0 0 12px;">Pour l’accepter, créez votre espace prestataire : il suffit de choisir un mot de passe.
          Vous y retrouverez ensuite vos missions et vos factures.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Ce lien est personnel et reste valable ${INVITATION_DAYS} jours.</p>`,
      { label: 'Créer mon compte et répondre', href: p.link }
    ),
  }),

  orderAnswered: (p: {
    managerName: string
    providerName: string
    title: string
    accepted: boolean
    note: string | null
  }) => ({
    subject: `${p.providerName} a ${p.accepted ? 'accepté' : 'refusé'} : ${p.title}`,
    html: layout(m, 
      p.accepted ? 'Bon de mission accepté' : 'Bon de mission refusé',
      `<p style="margin:0 0 12px;">Bonjour ${p.managerName},</p>
       <p style="margin:0 0 12px;">${p.providerName} a <strong>${p.accepted ? 'accepté' : 'refusé'}</strong>
          la mission « ${p.title} ».</p>
       ${p.note ? `<p style="margin:0 0 12px;padding:12px 14px;background:${t.carte};border-radius:8px;">${p.note}</p>` : ''}`,
      { label: 'Voir mes bons de mission', href: `${APP_URL}/bons-de-mission` }
    ),
  }),

  orderDue: (p: { managerName: string; providerName: string; title: string; end: string; id: string }) => ({
    subject: `Mission terminée ? ${p.title} — ${p.providerName}`,
    html: layout(m, 
      'La mission devait se terminer',
      `<p style="margin:0 0 12px;">Bonjour ${p.managerName},</p>
       <p style="margin:0 0 12px;">La mission « <strong>${p.title}</strong> » confiée à ${p.providerName}
          devait se terminer le ${formatDate(p.end)}.</p>
       <p style="margin:0;">Confirmez qu’elle a été réalisée comme prévu, ou ajustez la quantité et le
          montant : elle rejoindra alors automatiquement les prestations déclarées.</p>`,
      { label: 'Clôturer la mission', href: `${APP_URL}/bons-de-mission/${p.id}` }
    ),
  }),

  // ---------- Contrats ----------

  contractToSign: (p: {
    name: string
    senderName: string
    intitule: string
    resume: string[]
    link: string
  }) => ({
    subject: `Votre contrat avec ${m.company.name} — à signer`,
    html: layout(m, 
      'Votre contrat est prêt',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">${p.senderName} vous adresse votre <strong>${p.intitule}</strong>.</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">
         ${p.resume.map((r) => `<li style="margin-bottom:4px;">${r}</li>`).join('')}
       </ul>
       <p style="margin:0 0 12px;">Lisez-le en ligne puis signez-le en deux clics : votre nom, une case à cocher,
          c’est tout. Vous recevrez aussitôt le contrat signé en PDF.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Ce lien est personnel : ne le transférez pas.</p>`,
      { label: 'Lire et signer mon contrat', href: p.link }
    ),
  }),

  contractSigned: (p: {
    name: string
    signerName: string
    intitule: string
    date: string
    reference: string
    forSigner: boolean
    link: string
  }) => ({
    subject: p.forSigner
      ? `Votre contrat signé — ${p.intitule}`
      : `${p.signerName} a signé son contrat`,
    html: layout(m, 
      p.forSigner ? 'Votre contrat est signé' : 'Contrat signé',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">${
         p.forSigner
           ? `Votre <strong>${p.intitule}</strong> est signé.`
           : `<strong>${p.signerName}</strong> a signé son ${p.intitule.toLowerCase()}.`
       } Signature du ${p.date}, référence ${p.reference}.</p>
       <p style="margin:0;">Le document signé est classé sur la plateforme${
         p.forSigner ? ' et reste consultable depuis votre espace, dans « Mes contrats »' : ''
       }.</p>`,
      { label: p.forSigner ? 'Voir mon contrat' : 'Voir le contrat', href: p.link }
    ),
  }),

  // ---------- Messagerie ----------

  messageReceived: (p: {
    recipientName: string
    authorName: string
    subject: string
    excerpt: string
    href: string
  }) => ({
    subject: `Message de ${p.authorName} — ${p.subject}`,
    html: layout(m, 
      'Vous avez un nouveau message',
      `<p style="margin:0 0 12px;">Bonjour ${p.recipientName},</p>
       <p style="margin:0 0 12px;">${p.authorName} vous a écrit à propos de « ${p.subject} » :</p>
       <p style="margin:0 0 12px;padding:12px 14px;background:${t.carte};border-radius:8px;border-left:3px solid ${t.accent};">${p.excerpt}</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Répondez depuis la plateforme : l’échange reste attaché au dossier.</p>`,
      { label: 'Répondre', href: `${APP_URL}${p.href}` }
    ),
  }),

  // ---------- Calendrier mensuel ----------

  monthCalendar: (p: { name: string; public: 'prestataire' | 'salarie' | 'manager'; cycle: BillingCycle }) => {
    const c = p.cycle
    const ligne = (quand: string, quoi: string) =>
      `<tr><td style="padding:6px 12px 6px 0;white-space:nowrap;vertical-align:top;font-weight:600;color:${t.encre};">${quand}</td>
           <td style="padding:6px 0;vertical-align:top;">${quoi}</td></tr>`
    const lignes =
      p.public === 'manager'
        ? [
            ligne(`jusqu’au ${formatDateLong(c.declarationDeadline)}`, 'les prestataires déclarent ; vous pouvez déclarer pour eux et envoyer des bons de mission'),
            ligne(`${formatDate(c.reviewStart)} → ${formatDate(c.reviewEnd)}`, 'vous vérifiez, corrigez et complétez leurs prestations'),
            ligne(formatDateLong(c.statementDate), `envoi du bordereau global ; factures jusqu’au ${formatDateLong(c.invoiceDeadline)}`),
            ligne(formatDateLong(c.paymentDate), 'paiement'),
          ]
        : p.public === 'salarie'
          ? [
              ligne(`jusqu’au ${formatDateLong(c.declarationDeadline)}`, 'déclarez vos prestations et vos bonus'),
              ligne(`${formatDate(c.reviewStart)} → ${formatDate(c.reviewEnd)}`, 'vérification par votre manager'),
              ligne(formatDateLong(c.statementDate), 'transmission au service paie — aucune facture à faire'),
            ]
          : [
              ligne(`jusqu’au ${formatDateLong(c.declarationDeadline)}`, 'déclarez vos prestations du mois'),
              ligne(`${formatDate(c.reviewStart)} → ${formatDate(c.reviewEnd)}`, 'vérification par vos managers'),
              ligne(formatDateLong(c.statementDate), 'vous recevez votre bordereau'),
              ligne(`jusqu’au ${formatDateLong(c.invoiceDeadline)}`, 'générez ou déposez votre facture'),
              ligne(formatDateLong(c.paymentDate), 'paiement'),
            ]
    // Pourquoi on lui écrit, avant les dates : un calendrier sans raison ne
    // se lit pas. Chacun a la sienne, et elle n'est pas la même.
    const pourquoi =
      p.public === 'manager'
        ? `<p style="margin:0 0 12px;">Voici ce qu’on attend de vous ce mois-ci :</p>
           <ul style="margin:0 0 14px;padding-left:18px;">
             <li style="margin-bottom:6px;">vérifier les prestations des personnes qui vous ont désigné comme manager —
                 vous êtes prévenu par email dès qu’une déclaration vous revient ;</li>
             <li style="margin-bottom:6px;">déclarer vous-même pour l’un d’eux, ou lui envoyer un bon de mission, s’il ne l’a pas fait ;</li>
             <li>faire remonter une facture qui ne suit aucune prestation : en la déposant dans
                 Rémunérations puis Factures, ou en l’envoyant par email à la boîte de dépôt.</li>
           </ul>`
        : p.public === 'salarie'
          ? `<p style="margin:0 0 12px;">Vous êtes sous contrat : <strong>vous n’avez aucune facture à faire</strong>.
                Nous avons besoin de vos déclarations pour les vérifier, puis établir votre bulletin de paie.</p>`
          : `<p style="margin:0 0 12px;">Vous facturez : nous avons besoin de vos déclarations pour les vérifier,
                puis vous éditez votre facture depuis votre espace — elle est pré-remplie, vous n’avez rien à ressaisir.</p>`

    return {
      subject: `Calendrier ${c.label.startsWith('o') || c.label.startsWith('a') ? 'd’' : 'de '}${c.label} — ${m.appTitle}`,
      html: layout(m, 
        `Le calendrier de ${c.label}`,
        `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
         ${pourquoi}
         <p style="margin:0 0 12px;">Les dates à retenir :</p>
         <table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px;">${lignes.join('')}</table>`,
        { label: `Ouvrir ${m.appTitle}`, href: APP_URL }
      ),
    }
  },

  /**
   * L'objet nommait le SIRET et la facture pour tout le monde. Mhaude, qui
   * est vacataire, l'a reçu trois fois : elle n'a ni l'un ni l'autre, et
   * n'en a pas besoin. L'objet dit donc ce qui manque vraiment.
   */
  ficheIncomplete: (p: {
    name: string
    manque: string[]
    invoiceDeadline: string
    paymentDate: string
    /** Émet-il un document ? Un salarié est payé sur son bulletin. */
    facture?: boolean
  }) => ({
    subject: p.facture === false
      ? `Votre fiche est incomplète : il manque ${p.manque.length === 1 ? p.manque[0] : `${p.manque.length} informations`}`
      : `Sans votre SIRET et votre IBAN, votre facture ne peut pas être émise`,
    html: layout(m, 
      'Il manque quelques informations',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Votre fiche est incomplète. Il manque
          <strong>${p.manque.length === 1 ? p.manque[0] : `${p.manque.slice(0, -1).join(', ')} et ${p.manque.at(-1)}`}</strong>.</p>
       ${
         p.facture === false
           ? `<p style="margin:0 0 12px;">Vous n'avez aucune facture à établir — vos prestations partent au
          service paie et vous êtes payé sur votre bulletin. Ces informations servent à votre dossier :
          complétez-les quand vous avez deux minutes.</p>`
           : `<p style="margin:0 0 12px;">Sans ces informations, votre facture ne peut pas être éditée le
          <strong>${formatDateLong(p.invoiceDeadline)}</strong>, et le virement du
          ${formatDateLong(p.paymentDate)} ne partira pas. Vos prestations restent enregistrées :
          elles seront payées au cycle suivant, une fois votre fiche complétée.</p>`
       }
       <p style="margin:0;">Cela prend deux minutes, et c'est à faire une seule fois.</p>`,
      { label: 'Compléter ma fiche', href: `${APP_URL}/profil` }
    ),
  }),

  emailChange: (p: { name: string; ancienne: string; nouvelle: string; par: string }) => ({
    subject: `L’adresse de votre compte ${m.appTitle} a été modifiée`,
    html: layout(m, 
      'Votre adresse a changé',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">L’adresse de votre compte vient d’être remplacée par
          <strong>${p.nouvelle}</strong>, à la demande de ${p.par}.</p>
       <p style="margin:0 0 12px;">C’est désormais avec elle que vous vous connectez. Les liens d’accès
          envoyés à ${p.ancienne} ne fonctionnent plus.</p>
       <p style="margin:0;">Si vous n’êtes pas à l’origine de ce changement, prévenez immédiatement votre
          interlocuteur chez ${m.company.name}.</p>`
    ),
  }),

  declarationReminder: (p: { name: string; deadline: string; label: string }) => ({
    subject: `Dernier jour pour déclarer vos prestations de ${p.label} : ${formatDateLong(p.deadline)}`,
    html: layout(m, 
      'Pensez à déclarer vos prestations',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Vos prestations de ${p.label} doivent être déclarées
          <strong>au plus tard le ${formatDateLong(p.deadline)}</strong>.</p>
       <p style="margin:0;">Passé ce jour, vous pourrez encore les ajouter jusqu’à la fin du
          mois en cochant « déclaration tardive » sous la date : votre manager les verra avec
          les autres.</p>`,
      { label: 'Déclarer mes prestations', href: `${APP_URL}/missions/new` }
    ),
  }),

  /**
   * Pour qui s'est heurté à la fenêtre de vérification.
   *
   * L'écran lui a dit que le mois était fermé et qu'il fallait passer par
   * son manager. C'était faux, et beaucoup s'arrêtent là. On le lui dit.
   */
  declarationLate: (p: { name: string; label: string; reviewEnd: string }) => ({
    subject: `Vos prestations de ${p.label} : c’est encore possible jusqu’au ${formatDateLong(p.reviewEnd)}`,
    html: layout(m, 
      `Déclarer ${p.label}, c’est encore possible`,
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Si vous avez essayé de déclarer vos prestations de ${p.label}
          ces derniers jours, l’écran vous a répondu que le mois était fermé et qu’il fallait
          passer par votre manager. <strong>C’était inexact</strong>, et nous l’avons corrigé.</p>
       <p style="margin:0 0 12px;">Vous pouvez les saisir vous-même
          <strong>jusqu’au ${formatDateLong(p.reviewEnd)}</strong>. Sous la date de chaque ligne,
          cochez simplement « Déclaration tardive : le mois est en vérification ».</p>
       <p style="margin:0;">Désolé pour le détour.</p>`,
      { label: 'Déclarer mes prestations', href: `${APP_URL}/missions/new` }
    ),
  }),

  managerInvoiceReminder: (p: { name: string; label: string; deadline: string; adresse: string | null }) => ({
    subject: `Factures diverses de ${p.label} : à faire remonter avant le ${formatDateLong(p.deadline)}`,
    html: layout(m, 
      'Une facture à faire remonter ?',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Si vous avez une facture qui ne correspond à aucune prestation déclarée —
          un fournisseur, une commande ponctuelle, un intervenant extérieur — faites-la remonter
          <strong>avant le ${formatDateLong(p.deadline)}</strong> : c'est la date à laquelle toutes les
          factures du mois doivent être reçues pour partir au paiement.</p>
       <p style="margin:0 0 12px;">Deux façons, au choix :</p>
       <ul style="margin:0 0 12px; padding-left:18px;">
         <li style="margin-bottom:6px;">la déposer vous-même dans votre espace, onglet Rémunérations puis Factures ;</li>
         ${p.adresse ? `<li>ou l'envoyer simplement par email à <strong>${p.adresse}</strong>, depuis votre adresse professionnelle.</li>` : ''}
       </ul>
       <p style="margin:0;">Dans les deux cas elle est lue automatiquement et classée : vous n'avez rien à saisir.</p>`,
      { label: 'Déposer une facture', href: `${APP_URL}/remunerations?vue=factures` }
    ),
  }),

  /**
   * Le récapitulatif envoyé au service paie.
   *
   * Il liste ce qui est acquis, personne par personne, et dit franchement
   * ce qui ne l'est pas encore : envoyer un récapitulatif silencieux sur
   * les lignes en attente ferait payer un mois incomplet sans que personne
   * s'en aperçoive avant le bulletin.
   */
  socialRecap: (p: {
    label: string
    lignes: { personne: string; statut: string; net: number; detail: string[] }[]
    totalNet: number
    enAttente: { personne: string; n: number; total: number }[]
  }) => ({
    subject: `Éléments de paie de ${p.label} — ${money(p.totalNet)} net à payer`,
    html: layout(m, 
      `Éléments variables de ${p.label}`,
      `<p style="margin:0 0 14px;">Voici les prestations validées de ${p.label}, à porter sur les bulletins.</p>
       ${p.lignes
         .map(
           (l) => `
         <div style="margin:0 0 14px;padding:12px 14px;background:${t.fond};border-radius:8px;">
           <p style="margin:0 0 6px;font-weight:600;color:${t.encre};">${l.personne}
             <span style="font-weight:400;color:#8a7f6a;">— ${l.statut}</span></p>
           <p style="margin:0 0 6px;font-size:16px;font-weight:600;color:${t.encre};">${money(l.net)} net à payer</p>
           <ul style="margin:0;padding-left:18px;font-size:13px;color:#3b4c63;">
             ${l.detail.map((d) => `<li style="margin:2px 0;">${d}</li>`).join('')}
           </ul>
         </div>`
         )
         .join('')}
       <p style="margin:14px 0 0;padding-top:12px;border-top:1px solid ${t.filet};font-size:15px;">
         <strong>Total : ${money(p.totalNet)} net à payer</strong></p>
       <p style="margin:8px 0 0;font-size:13px;color:#8a7f6a;">
         Ces montants sont ceux que la personne doit toucher : l'abattement de charges prévu au
         contrat en a déjà été retiré. Aucune retenue à appliquer dessus.</p>
       ${
         p.enAttente.length
           ? `<p style="margin:16px 0 0;padding:10px 12px;background:#fdf7e6;border:1px solid #e5ddc8;border-radius:8px;font-size:13px;color:#6b5b2a;">
                <strong>Pas encore validé, donc pas dans ce total :</strong><br>
                ${p.enAttente.map((a) => `${a.personne} — ${a.n} ligne${a.n > 1 ? 's' : ''}, ${money(a.total)}`).join('<br>')}
              </p>`
           : ''
       }`
    ),
  }),

  /**
   * La relance de vérification, mais pour les seuls salariés.
   *
   * La paie ne suit pas le rythme des factures : un bulletin se prépare
   * plus tôt qu'un virement, et une ligne validée trop tard bascule sur le
   * mois suivant. On relance donc à part, en le disant.
   */
  socialReminder: (p: { name: string; count: number; total: number; gens: string[]; label: string }) => ({
    subject: `Paie de ${p.label} : ${p.count} prestation${p.count > 1 ? 's' : ''} de salariés à valider`,
    html: layout(m, 
      'La paie n’attend pas',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;"><strong>${p.count} prestation${p.count > 1 ? 's' : ''}</strong>
          (${money(p.total)}) de personnes <strong>sous contrat</strong> attendent votre validation :
          ${p.gens.join(', ')}.</p>
       <p style="margin:0;">Ces montants partent sur leur bulletin de salaire, pas sur une facture.
          Le service paie les attend avant les autres : une ligne validée trop tard bascule sur le
          mois suivant.</p>`,
      { label: 'Valider ces prestations', href: `${APP_URL}/validation` }
    ),
  }),

  reviewReminder: (p: { name: string; count: number; total: number; reviewEnd: string; label: string }) => ({
    subject: `Vérification de ${p.label} : ${p.count} prestation${p.count > 1 ? 's' : ''} à valider avant le ${formatDate(p.reviewEnd)}`,
    html: layout(m, 
      'À vous de vérifier',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">La période de déclaration de ${p.label} est close.
          <strong>${p.count} prestation${p.count > 1 ? 's' : ''}</strong> (${money(p.total)} HT) attendent votre validation.</p>
       <p style="margin:0;">Vous avez jusqu’au <strong>${formatDateLong(p.reviewEnd)}</strong> pour valider, corriger
          ou compléter : le bordereau global part le lendemain.</p>`,
      { label: 'Vérifier les prestations', href: `${APP_URL}/validation` }
    ),
  }),

  /**
   * La veille de clôture, 4 h avant la fin : ce que chaque manager n'a pas
   * validé (et qui ne sera donc pas sur le bordereau), plus les factures
   * commencées mais jamais transmises faute de PDF.
   */
  veilleVerificationAdmin: (p: {
    adminName: string
    label: string
    reviewEnd: string
    attente: { nom: string; n: number; total: number; prestataires: { nom: string; n: number; total: number }[] }[]
    sansPdf: { prestataire: string; number: string; total: number; depuis: string }[]
  }) => {
    const n = p.attente.reduce((s, g) => s + g.n, 0)
    const total = p.attente.reduce((s, g) => s + g.total, 0)
    return {
      subject:
        n > 0
          ? `Clôture ce soir : ${n} prestation${n > 1 ? 's' : ''} non validée${n > 1 ? 's' : ''} (${money(total)} HT), ${p.attente.length} manager${p.attente.length > 1 ? 's' : ''}`
          : `Clôture ce soir : ${p.sansPdf.length} facture${p.sansPdf.length > 1 ? 's' : ''} en attente du PDF`,
      html: layout(m,
        `Vérification de ${p.label} : clôture ce soir`,
        `<p style="margin:0 0 12px;">Bonjour ${p.adminName},</p>
         ${
           n > 0
             ? `<p style="margin:0 0 12px;">La vérification se termine ce soir (${formatDateLong(p.reviewEnd)}) à minuit.
                  Ce qui n’est pas validé d’ici là ne part pas sur le bordereau de demain : le prestataire ne sera pas payé ce mois-ci.</p>
                ${p.attente
                  .map(
                    (g) => `<p style="margin:14px 0 4px;"><strong>${g.nom}</strong> — ${g.n} prestation${g.n > 1 ? 's' : ''}, ${money(g.total)} HT</p>
                      <ul style="margin:0 0 8px;padding-left:18px;">
                        ${g.prestataires
                          .map((pr) => `<li style="margin:0 0 4px;">${pr.nom} · ${money(pr.total)} HT${pr.n > 1 ? ` (${pr.n} lignes)` : ''}</li>`)
                          .join('')}
                      </ul>`
                  )
                  .join('')}`
             : `<p style="margin:0 0 12px;">Toutes les prestations du mois sont validées.</p>`
         }
         ${
           p.sansPdf.length > 0
             ? `<p style="margin:18px 0 4px;"><strong>Factures en attente du PDF</strong> : le prestataire l’a créée mais n’a pas déposé son PDF.
                  Elle n’est ni transmise ni payée tant qu’il ne l’a pas fait.</p>
                <ul style="margin:0 0 8px;padding-left:18px;">
                  ${p.sansPdf
                    .map((f) => `<li style="margin:0 0 4px;">${f.prestataire} · ${f.number} · ${money(f.total)} · créée le ${formatDate(f.depuis)}</li>`)
                    .join('')}
                </ul>`
             : ''
         }`,
        { label: 'Ouvrir la validation', href: `${APP_URL}/validation` }
      ),
    }
  },

  veilleVerificationManager: (p: {
    name: string
    label: string
    attente: { n: number; total: number; prestataires: { nom: string; n: number; total: number }[] }
  }) => ({
    subject: `Ce soir minuit : ${p.attente.n} prestation${p.attente.n > 1 ? 's' : ''} de ${p.label} encore à valider`,
    html: layout(m,
      'Dernières heures pour valider',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">La vérification de ${p.label} se termine ce soir à minuit. Il vous reste
          <strong>${p.attente.n} prestation${p.attente.n > 1 ? 's' : ''}</strong> (${money(p.attente.total)} HT) à valider :</p>
       <ul style="margin:0 0 12px;padding-left:18px;">
         ${p.attente.prestataires
           .map((pr) => `<li style="margin:0 0 4px;">${pr.nom} · ${money(pr.total)} HT${pr.n > 1 ? ` (${pr.n} lignes)` : ''}</li>`)
           .join('')}
       </ul>
       <p style="margin:0;">Ce qui n’est pas validé ce soir ne part pas sur le bordereau de demain : le prestataire attendra le mois suivant.</p>`,
      { label: 'Valider maintenant', href: `${APP_URL}/validation` }
    ),
  }),

  commissionsReminder: (p: { name: string; label: string; avant: string; depot: string; href: string }) => ({
    subject: `Commissions de ${p.label} : à vérifier sur HubDiploma avant le ${formatDate(p.avant)}`,
    html: layout(m, 
      'Vos commissions à vérifier',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Les suggestions de commissions de ${p.label} vous attendent sur HubDiploma,
          avec les appels de chacun. Vérifiez que tout est bon (doublons, montants) et prévalidez.</p>
       <p style="margin:0;">Une ligne prévalidée permet au commercial de déposer sa facture, jusqu'au ${formatDate(p.depot)}.
          Passé cette date, elle part sur le mois suivant.</p>`,
      { label: 'Voir les commissions', href: p.href }
    ),
  }),

  statementSent: (p: {
    providerName: string
    total: number
    lines: number
    label: string
    deadline: string
    paymentDate: string
    salaried: boolean
    /** La plateforme a déjà produit la facture : il n'y a rien à faire. */
    facturePrete?: boolean
  }) => ({
    subject: p.salaried
      ? `Vos éléments de ${p.label} sont transmis à la paie`
      : `Votre bordereau de ${p.label} — ${money(p.total)} HT — facture avant le ${formatDate(p.deadline)}`,
    html: layout(m, 
      p.salaried ? 'Vos éléments sont transmis' : 'Votre bordereau est prêt',
      p.salaried
        ? `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
           <p style="margin:0;">Vos ${p.lines} élément${p.lines > 1 ? 's' : ''} validé${p.lines > 1 ? 's' : ''} de ${p.label}
              (${money(p.total)}) sont transmis au service paie. Vous n’avez rien d’autre à faire.</p>`
        : `<p style="margin:0 0 12px;">Bonjour ${p.providerName},</p>
           <p style="margin:0 0 12px;">Votre bordereau de ${p.label} réunit <strong>${p.lines} prestation${p.lines > 1 ? 's' : ''}</strong>,
              tous pôles confondus, pour <strong>${money(p.total)} HT</strong>.</p>
           ${
             p.facturePrete
               ? `<p style="margin:0 0 12px;"><strong>Votre facture est déjà établie</strong> à partir de ce bordereau :
                    vous n'avez rien à faire. Vous pouvez la consulter et la télécharger depuis votre espace.</p>`
               : `<p style="margin:0 0 12px;">Déposez votre facture
                    <strong>au plus tard le ${formatDateLong(p.deadline)}</strong>.</p>`
           }
           <p style="margin:0;">Paiement le ${formatDateLong(p.paymentDate)}.
              Un point à discuter ? Écrivez à votre manager depuis votre bordereau.</p>`,
      {
        label: p.salaried ? 'Voir mes prestations' : p.facturePrete ? 'Voir ma facture' : 'Déposer ma facture',
        href: `${APP_URL}${p.salaried ? '/missions' : '/factures'}`,
      }
    ),
  }),

  // ---------- Factures diverses ----------

  miscInvoiceFiled: (p: { name: string; supplier: string; number: string; total: number; created: boolean }) => ({
    subject: `Facture ${p.number} de ${p.supplier} bien reçue`,
    html: layout(m, 
      'Facture enregistrée',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">La facture <strong>${p.number}</strong> de ${p.supplier}
          (${money(p.total)} TTC) est enregistrée dans les factures validées.</p>
       ${p.created ? '<p style="margin:0;color:#7d8c9e;font-size:13px;">Ce fournisseur n’existait pas : sa fiche a été créée à partir de la facture.</p>' : ''}`,
      { label: 'Voir la facture', href: `${APP_URL}/remunerations?vue=factures&onglet=diverses` }
    ),
  }),

  /** Remplace le mail mensuel « Demande d'informations — Payes ». */
  payrollInputsRequest: (p: { name: string; label: string; deadline: string; relance: boolean }) => ({
    subject: p.relance
      ? `Rappel — vos éléments de paie de ${p.label}`
      : `Vos éléments de paie de ${p.label}`,
    html: layout(m, 
      p.relance ? 'Il manque vos éléments de paie' : 'Vos éléments de paie du mois',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Pour préparer votre bulletin de ${p.label}, indiquez en une minute :</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">
         <li style="margin-bottom:4px;">vos heures supplémentaires ;</li>
         <li style="margin-bottom:4px;">vos congés payés ou sans solde ;</li>
         <li style="margin-bottom:4px;">votre abonnement de transport, avec le justificatif ;</li>
         <li>votre choix sur la mutuelle d’entreprise.</li>
       </ul>
       <p style="margin:0 0 12px;">À renseigner <strong>avant le ${formatDateLong(p.deadline)}</strong>.
          Rien à renvoyer par email : tout se fait depuis votre espace, et vous pouvez corriger jusqu’à la clôture.</p>`,
      { label: 'Renseigner mes éléments', href: `${APP_URL}/elements-paie` }
    ),
  }),

  // Espace Social : demande, relance, renvoi pour correction, envoi à Net Paye.
  socialDemande: (p: { name: string; label: string; cloture: string; relance: boolean; vacataire: boolean }) => ({
    subject: p.relance ? `Rappel — vos éléments de paie de ${p.label}` : `Vos éléments de paie de ${p.label}`,
    html: layout(m,
      p.relance ? 'Il manque vos éléments de paie' : 'Vos éléments de paie du mois',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Pour préparer votre bulletin de ${p.label}, indiquez en une minute${p.vacataire ? ' (vos missions du mois sont reprises d’office)' : ''} :</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">
         <li style="margin-bottom:4px;">votre abonnement de transport, avec le justificatif ;</li>
         <li style="margin-bottom:4px;">vos congés payés, sans solde ou arrêts ;</li>
         <li style="margin-bottom:4px;">vos heures supplémentaires et qui les a validées ;</li>
         <li>votre situation de mutuelle.</li>
       </ul>
       <p style="margin:0 0 12px;">À renseigner <strong>avant ${p.cloture}</strong>. Rien à signaler ? Un clic sur « Rien à signaler ce mois-ci » suffit, et les rappels s’arrêtent.</p>`,
      { label: 'Renseigner mes éléments', href: `${APP_URL}/elements-paie` }
    ),
  }),

  socialRetour: (p: { name: string; label: string; commentaire: string }) => ({
    subject: `Vos éléments de paie de ${p.label} : une correction est demandée`,
    html: layout(m,
      'Une correction est demandée',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">L’équipe paie a relu vos éléments de ${p.label} et vous demande :</p>
       <p style="margin:0 0 12px;padding:10px 14px;background:#f6f1e7;border-radius:8px;">${p.commentaire.replace(/</g, '&lt;')}</p>
       <p style="margin:0;">Corrigez directement dans votre espace.</p>`,
      { label: 'Corriger mes éléments', href: `${APP_URL}/elements-paie` }
    ),
  }),

  socialCloture: (p: { label: string; groupe: string; aValider: number; sansReponse: string[]; anomalies: number }) => ({
    subject: `Paie de ${p.label} (${p.groupe.toLowerCase()}) : saisie close, ${p.aValider} à valider`,
    html: layout(m,
      'La saisie du mois est close',
      `<p style="margin:0 0 12px;">La saisie des éléments variables de ${p.label} — ${p.groupe.toLowerCase()} — vient de se fermer.</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">
         <li style="margin-bottom:4px;"><strong>${p.aValider}</strong> saisie(s) à valider${p.anomalies ? `, dont ${p.anomalies} avec une anomalie signalée` : ''} ;</li>
         <li>${p.sansReponse.length ? `sans réponse : ${p.sansReponse.join(', ')}` : 'tout le monde a répondu'}.</li>
       </ul>
       <p style="margin:0;">Rien ne part chez Net Paye sans votre validation.</p>`,
      { label: 'Ouvrir l’Espace Social', href: `${APP_URL}/social` }
    ),
  }),

  socialNonEnvoye: (p: { label: string; groupe: string; noms: string[]; query: string }) => ({
    subject: `Paie de ${p.label} (${p.groupe.toLowerCase()}) : ${p.noms.length} saisie(s) validée(s) pas envoyée(s) à Net Paye`,
    html: layout(m,
      'Des éléments validés ne sont pas partis',
      `<p style="margin:0 0 12px;">Les éléments de ${p.label} — ${p.groupe.toLowerCase()} — sont validés mais n'ont pas été
          envoyés à Net Paye : ${p.noms.join(', ')}.</p>
       <p style="margin:0 0 12px;">Tant que l'envoi n'est pas fait, ces personnes ne sont pas payées.</p>
       <p style="margin:0;">Ouvrez l'onglet <strong>${p.groupe}</strong> de ${p.label} et cliquez « Envoyer à Net Paye ».
          Ce rappel revient chaque jour jusqu'à l'envoi.</p>`,
      { label: 'Ouvrir l’Espace Social', href: `${APP_URL}/social?${p.query}` }
    ),
  }),

  socialNetPaye: (p: {
    nom: string
    label: string
    groupe: string
    salaries: number
    lignes: number
    manquants: string[]
    pieces: string[]
    transport?: { salaries: number; rembourse: number } | null
    /** Vacataires : le net à payer de chacun, à ne jamais saisir comme un brut. */
    /** Avec un taux (propre à chaque vacataire) : quantité × taux brut, calculés depuis le net. */
    netVacataires?: { nom: string; net: number; heures?: number; quantite?: number; unite?: string; tauxBrut?: number; brut?: number; tauxCotisations?: number }[]
    /** Nombre de relevés de vacations joints, à faire signer. */
    releves?: number
  }) => {
    const pct = (t?: number) => `${String(t ?? 0).replace('.', ',')} %`
    const brut = (p.netVacataires ?? []).filter((v) => v.quantite != null)
    const nets = (p.netVacataires ?? []).filter((v) => v.quantite == null)
    return {
    subject: `${m.company.name} — éléments variables de ${p.label} (${p.groupe})`,
    html: layout(m,
      `Éléments variables de ${p.label}`,
      `<p style="margin:0 0 12px;">Bonjour ${p.nom},</p>
       <p style="margin:0 0 12px;">Vous trouverez en pièce jointe le fichier d’import Silae des éléments variables de ${p.label} — ${p.groupe.toLowerCase()} : ${p.salaries} salarié(s), ${p.lignes} ligne(s), au format Matricule / Code / Valeur / Date début / Date fin. Toutes les lignes ont été validées par l’équipe paie.</p>
       ${p.manquants.length ? `<p style="margin:0 0 12px;color:#9a3412;">Code Silae encore à nous indiquer, laissé vide dans le fichier : ${p.manquants.join(', ')}.</p>` : ''}
       ${brut.length ? `<p style="margin:0 0 6px;padding:10px 14px;background:#fff4e5;border-radius:8px;"><strong>Vacataires : quantité × taux brut.</strong> Le taux brut est calculé à partir du net que le vacataire doit toucher, avec le taux de cotisations salariales propre à chacun (indiqué ci-dessous) : brut × (1 − taux) redonne ce net au centime. Si Silae applique un autre taux pour l’un d’eux, merci de nous le dire avant l’édition des bulletins : le net à payer, lui, ne doit pas changer. Chaque vacataire a ses lignes, même à 0 : sans ligne, Silae reprendrait le mois précédent. Récapitulatif joint (recapitulatif-brut-vacataires)${p.releves ? `, et ${p.releves} relevé(s) de vacations à signer` : ''}.</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">${brut.map((v) => `<li>${v.nom} : ${String(v.quantite).replace('.', ',')} ${v.unite ?? ''} × ${(v.tauxBrut ?? 0).toFixed(4).replace('.', ',')} € = ${(v.brut ?? 0).toFixed(2).replace('.', ',')} € brut (cotisations ${pct(v.tauxCotisations)}) · <strong>${v.net.toFixed(2).replace('.', ',')} € net à payer</strong>${v.heures != null ? ` · ${String(v.heures).replace('.', ',')} h` : ''}</li>`).join('')}</ul>` : ''}
       ${nets.length ? `<p style="margin:0 0 6px;padding:10px 14px;background:#fff4e5;border-radius:8px;"><strong>Vacataires${brut.length ? ' sans taux de cotisations connu' : ''} : montants NETS À PAYER, pas des bruts.</strong> Le brut est à reconstituer dans Silae pour que le salarié touche exactement ce net. Chaque vacataire a sa ligne, même à 0 € : sans ligne, Silae reprendrait le montant du mois précédent. Récapitulatif joint (recapitulatif-${brut.length ? 'brut' : 'net'}-vacataires), avec les heures.</p>
       <ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">${nets.map((v) => `<li>${v.nom} : <strong>${v.net.toFixed(2).replace('.', ',')} € net à payer</strong>${v.heures != null ? ` · ${String(v.heures).replace('.', ',')} h` : ''}</li>`).join('')}</ul>` : ''}
       ${p.transport ? `<p style="margin:0 0 12px;"><strong>Transport à saisir à la main</strong> : il n’est pas dans le fichier d’import (code Silae en attente). Le récapitulatif joint donne, pour ${p.transport.salaries} salarié(s), l’abonnement et le montant remboursé à 50 % (${p.transport.rembourse.toFixed(2).replace('.', ',')} € au total), avec les justificatifs.</p>` : ''}
       ${p.pieces.length ? `<p style="margin:0 0 6px;">Justificatifs joints :</p><ul style="margin:0 0 12px;padding-left:18px;color:#3b4c63;">${p.pieces.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
       ${brut.length ? '<p style="margin:0;">Le net à payer de chaque vacataire est celui du récapitulatif : c’est lui qui fait foi.</p>' : '<p style="margin:0;">Les montants des vacataires sont des nets : le brut est à reconstituer dans Silae.</p>'}`
    ),
    }
  },

  payslipFiled: (p: { name: string; personne: string; periode: string }) => ({
    subject: `Bulletin de ${p.personne} classé — ${p.periode}`,
    html: layout(m, 
      'Bulletin de salaire classé',
      `<p style="margin:0 0 12px;">Bonjour ${p.name},</p>
       <p style="margin:0 0 12px;">Le bulletin de <strong>${p.personne}</strong> pour ${p.periode} est enregistré.</p>
       <p style="margin:0;color:#7d8c9e;font-size:13px;">Il le retrouve dans son espace, rubrique « Mes documents ».</p>`,
      { label: 'Voir la paie', href: `${APP_URL}/admin/paie?onglet=bulletins` }
    ),
  }),

  inboundRefused: (p: { reason: string }) => ({
    subject: 'Votre facture n’a pas pu être enregistrée',
    html: layout(m, 
      'Facture non enregistrée',
      `<p style="margin:0 0 12px;">Bonjour,</p>
       <p style="margin:0;">${p.reason}</p>`
    ),
    }),
  }
}
