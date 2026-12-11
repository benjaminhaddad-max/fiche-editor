'use server'

import { redirect } from 'next/navigation'
import { requireRole } from '@/lib/auth'
import { fermerCoffre, ouvrirCoffre, verifierMotDePasse } from '@/lib/coffre'

export interface CoffreResult {
  error?: string
}

export async function deverrouiller(_prev: CoffreResult, form: FormData): Promise<CoffreResult> {
  const user = await requireRole('admin')
  const mdp = String(form.get('motDePasse') ?? '')
  if (!(await verifierMotDePasse('informations', mdp))) {
    // Ralentit les essais en série.
    await new Promise((r) => setTimeout(r, 1500))
    return { error: 'Mot de passe incorrect.' }
  }
  await ouvrirCoffre('informations', user.id)
  redirect('/admin/informations')
}

export async function verrouiller(): Promise<void> {
  await requireRole('admin')
  await fermerCoffre()
  redirect('/admin/informations')
}
