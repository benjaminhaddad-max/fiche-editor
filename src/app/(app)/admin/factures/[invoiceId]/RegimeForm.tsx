'use client'

import { useActionState, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { definirRegimeFacture, type RegimeResultat } from '@/app/(app)/admin/factures/actions'

/**
 * Choix AE / DA d'une facture remontée.
 *
 * Le formulaire « action={serverAction} » restait bloqué sur « Enregistrement… »
 * en production (Nolwenn, 01/12/2026) alors que l'enregistrement était fait :
 * la réponse de l'action, qui renvoyait toute la page revalidée, ne terminait
 * jamais la transition côté navigateur. Ici l'action renvoie juste un résultat,
 * le bouton se libère, et la page est rechargée à part (router.refresh).
 */
export function RegimeForm({
  invoiceId,
  regime,
  modele,
  libellesModeles,
}: {
  invoiceId: string
  regime: 'ae' | 'da'
  modele: string
  libellesModeles: { value: string; label: string }[]
}) {
  const router = useRouter()
  const [etat, action, pending] = useActionState<RegimeResultat | null, FormData>(
    (_prev, fd) => definirRegimeFacture(fd),
    null,
  )
  const [choixRegime, setChoixRegime] = useState(regime)
  const [choixModele, setChoixModele] = useState(modele)

  useEffect(() => {
    if (etat?.ok) router.refresh()
  }, [etat, router])

  return (
    <form action={action} className="mt-3 flex flex-wrap items-end gap-3">
      <input type="hidden" name="invoice_id" value={invoiceId} />
      <label className="text-xs text-muted">
        Régime
        <select
          name="regime"
          value={choixRegime}
          onChange={(e) => setChoixRegime(e.target.value as 'ae' | 'da')}
          className="field mt-1 block"
        >
          <option value="ae">AE (auto-entrepreneur)</option>
          <option value="da">DA (droits d’auteur)</option>
        </select>
      </label>
      <label className="text-xs text-muted">
        Modèle DA
        <select
          name="da_model"
          value={choixModele}
          onChange={(e) => setChoixModele(e.target.value)}
          className="field mt-1 block"
        >
          {libellesModeles.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" size="sm" variant="secondary" disabled={pending}>
        {pending ? 'Enregistrement…' : 'Enregistrer'}
      </Button>
      {!pending && etat?.ok && <span className="text-xs text-emerald-700">Enregistré.</span>}
      {!pending && etat?.error && <span className="text-xs text-red-700">{etat.error}</span>}
    </form>
  )
}
