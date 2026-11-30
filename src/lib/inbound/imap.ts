import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import { traiterCourriel } from '@/lib/inbound/traiter'
import { identifiantsDepot, servedBrandIds, type BrandId } from '@/lib/brand'
import { sousMarque } from '@/lib/brand/actif'
import { createServiceClient } from '@/lib/supabase/service'

export interface Bilan {
  lus: number
  traites: number
  ignores: number
  erreurs: number
}

interface Boite {
  brand: BrandId
  user: string
  pass: string
}

const vide = (): Bilan => ({ lus: 0, traites: 0, ignores: 0, erreurs: 0 })

/**
 * Les boîtes de dépôt que ce déploiement doit relever : une par école.
 *
 * Une facture déposée est rapprochée de l'équipe de son école. Relever la
 * boîte de Medibox sous la marque du déploiement chercherait donc
 * l'expéditeur dans l'équipe de Diploma, et l'accusé de réception partirait
 * au mauvais manager. Chaque boîte se relève sous son école.
 *
 * Deux écoles qui partagent une adresse ne la relèvent qu'une fois, sous la
 * marque du déploiement : `servedBrandIds()` la place en tête.
 */
export function boitesDeDepot(): Boite[] {
  const boites: Boite[] = []
  const vues = new Set<string>()
  for (const brand of servedBrandIds()) {
    const { email: user, motDePasse: pass } = identifiantsDepot(brand)
    if (!user || !pass || vues.has(user.toLowerCase())) continue
    vues.add(user.toLowerCase())
    boites.push({ brand, user, pass })
  }
  return boites
}

export function boiteConfiguree(): boolean {
  return boitesDeDepot().length > 0
}

/**
 * Relève les boîtes de dépôt, chacune sous l'école à laquelle elle appartient.
 *
 * Une boîte qui refuse la connexion — mot de passe d'application révoqué,
 * IMAP coupé — ne doit pas empêcher les autres d'être relevées.
 */
export async function releverBoite(max = 10): Promise<Bilan & { boites: Record<string, Bilan> }> {
  const total = vide()
  const boites: Record<string, Bilan> = {}
  for (const boite of boitesDeDepot()) {
    let bilan: Bilan
    try {
      bilan = await sousMarque(boite.brand, () => releverUneBoite(boite, max))
    } catch (err) {
      console.error('[depotfactures]', boite.user, err)
      bilan = { ...vide(), erreurs: 1 }
    }
    boites[boite.brand] = bilan
    total.lus += bilan.lus
    total.traites += bilan.traites
    total.ignores += bilan.ignores
    total.erreurs += bilan.erreurs
  }
  return { ...total, boites }
}

/** Combien de jours en arrière la relève reprend les messages non notés. */
const FENETRE_JOURS = 7

/**
 * Relève une boîte depotfactures@ (Gmail, IMAP).
 *
 * Le drapeau « lu » ne dit pas si un message a été traité : il suffit que
 * quelqu'un ouvre la boîte dans Gmail pour qu'un message soit lu sans
 * qu'aucune facture n'ait été créée. Chaque message traité est donc noté
 * dans inv_depot_messages, et la relève reprend tout ce qui est arrivé ces
 * derniers jours sans y figurer, lu ou non. Un message qui échoue n'est pas
 * noté et sera repris au passage suivant.
 */
async function releverUneBoite(boite: Boite, max: number): Promise<Bilan> {
  const bilan = vide()
  const db = createServiceClient()
  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user: boite.user, pass: boite.pass },
    logger: false,
  })
  await client.connect()
  const verrou = await client.getMailboxLock('INBOX')
  try {
    const depuis = new Date(Date.now() - FENETRE_JOURS * 86_400_000)
    const recents = (await client.search({ since: depuis }, { uid: true })) || []
    const validite = client.mailbox ? String(client.mailbox.uidValidity) : '0'
    const candidats: { uid: number; cle: string }[] = []
    if (recents.length) {
      for await (const m of client.fetch(recents.join(','), { envelope: true }, { uid: true })) {
        candidats.push({ uid: m.uid, cle: m.envelope?.messageId || `uid:${validite}:${m.uid}` })
      }
    }
    const { data: notes } = candidats.length
      ? await db
          .from('inv_depot_messages')
          .select('message_key')
          .eq('boite', boite.user.toLowerCase())
          .in('message_key', candidats.map((c) => c.cle))
      : { data: [] as { message_key: string }[] }
    const dejaTraites = new Set((notes ?? []).map((n) => n.message_key))
    const aTraiter = candidats.filter((c) => !dejaTraites.has(c.cle)).slice(0, max)

    for (const { uid, cle } of aTraiter) {
      bilan.lus++
      try {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true })
        if (!msg || !msg.source) continue
        const mail = await simpleParser(msg.source)
        const adresses = [
          ...(mail.from?.value ?? []),
          ...(Array.isArray(mail.replyTo) ? mail.replyTo.flatMap((r) => r.value) : (mail.replyTo?.value ?? [])),
        ]
          .map((a) => a.address)
          .filter((a): a is string => Boolean(a))
        for (const entete of ['x-original-from', 'x-original-sender']) {
          const v = mail.headers.get(entete)
          const texte = typeof v === 'string' ? v : JSON.stringify(v ?? '')
          adresses.push(...(texte.match(/[\w.+-]+@[\w.-]+/g) ?? []))
        }

        const issue = await traiterCourriel({
          expediteurs: adresses,
          sujet: mail.subject ?? null,
          messageId: mail.messageId ?? null,
          pieces: mail.attachments
            .filter((a) => a.contentType === 'application/pdf' || a.filename?.toLowerCase().endsWith('.pdf'))
            .map((a) => ({
              nom: a.filename?.toLowerCase().endsWith('.pdf') ? a.filename : `${a.filename ?? 'facture'}.pdf`,
              contenu: a.content,
            })),
        })
        if (issue === 'ignore') bilan.ignores++
        else bilan.traites++
        await db
          .from('inv_depot_messages')
          .upsert({ boite: boite.user.toLowerCase(), message_key: cle, brand: boite.brand }, { onConflict: 'boite,message_key' })
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true })
      } catch (err) {
        bilan.erreurs++
        console.error('[depotfactures]', boite.user, uid, err)
      }
    }
  } finally {
    verrou.release()
    await client.logout()
  }
  return bilan
}
