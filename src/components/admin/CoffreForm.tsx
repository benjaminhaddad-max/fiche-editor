'use client'

import { useActionState } from 'react'
import { Lock } from 'lucide-react'
import { deverrouiller, type CoffreResult } from '@/app/(app)/admin/informations/actions'

export function CoffreForm() {
  const [state, action, pending] = useActionState<CoffreResult, FormData>(deverrouiller, {})
  return (
    <form action={action} className="flex max-w-sm flex-col gap-3">
      <label className="text-sm font-medium text-navy" htmlFor="motDePasse">
        Mot de passe
      </label>
      <input
        id="motDePasse"
        name="motDePasse"
        type="password"
        autoComplete="off"
        required
        className="rounded-lg border border-line px-3 py-2 text-sm"
      />
      {state.error && <p className="text-sm text-red-700">{state.error}</p>}
      <button
        type="submit"
        disabled={pending}
        className="inline-flex items-center justify-center gap-2 rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-cream disabled:opacity-60"
      >
        <Lock size={14} /> {pending ? 'Vérification…' : 'Ouvrir'}
      </button>
    </form>
  )
}
