import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto'
import { cookies } from 'next/headers'
import { createServiceClient } from '@/lib/supabase/service'

/**
 * Pages protégées par un mot de passe en plus du rôle admin (onglet
 * « Informations », Nolwenn 11/12/2026). La table inv_coffre ne garde que
 * le sel et le hash scrypt ; elle n'est lisible qu'avec la clé de service.
 * Une fois le mot de passe vérifié, un cookie httpOnly signé ouvre la page
 * pour 8 h, pour cet utilisateur seulement.
 */
export const COFFRE_COOKIE = 'inv_coffre_informations'
const DUREE_S = 60 * 60 * 8

function secret(): string {
  const s = process.env.IMPERSONATION_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!s) throw new Error('Aucun secret disponible pour signer l’accès.')
  return s
}

const signe = (userId: string, exp: number, hash: string) =>
  createHmac('sha256', secret()).update(`${userId}.${exp}.${hash}`).digest('hex')

async function lireCoffre(cle: string): Promise<{ sel: string; hash: string } | null> {
  const { data } = await createServiceClient().from('inv_coffre').select('sel, hash').eq('cle', cle).maybeSingle()
  return data ?? null
}

export async function verifierMotDePasse(cle: string, motDePasse: string): Promise<boolean> {
  const c = await lireCoffre(cle)
  if (!c || !motDePasse) return false
  const attendu = Buffer.from(c.hash, 'hex')
  const donne = scryptSync(motDePasse.trim(), c.sel, attendu.length)
  return timingSafeEqual(attendu, donne)
}

export async function ouvrirCoffre(cle: string, userId: string): Promise<void> {
  const c = await lireCoffre(cle)
  if (!c) return
  const exp = Math.floor(Date.now() / 1000) + DUREE_S
  ;(await cookies()).set(COFFRE_COOKIE, `${exp}.${signe(userId, exp, c.hash)}`, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/admin/informations',
    maxAge: DUREE_S,
  })
}

export async function fermerCoffre(): Promise<void> {
  ;(await cookies()).delete({ name: COFFRE_COOKIE, path: '/admin/informations' })
}

/** Le cookie est-il valide pour cet utilisateur ? Changer le mot de passe le révoque. */
export async function coffreOuvert(cle: string, userId: string): Promise<boolean> {
  const v = (await cookies()).get(COFFRE_COOKIE)?.value
  const [e, sig] = v?.split('.') ?? []
  const exp = Number(e)
  if (!sig || !Number.isFinite(exp) || exp < Date.now() / 1000) return false
  const c = await lireCoffre(cle)
  if (!c) return false
  const attendu = Buffer.from(signe(userId, exp, c.hash), 'hex')
  const donne = Buffer.from(sig, 'hex')
  return donne.length === attendu.length && timingSafeEqual(attendu, donne)
}
