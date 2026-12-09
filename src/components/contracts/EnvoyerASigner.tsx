'use client'

import { useActionState } from 'react'
import { Send } from 'lucide-react'
import { envoyerContrat, type ContractResult } from '@/app/(app)/admin/contrats/actions'
import { SubmitButton } from '@/components/ui/SubmitButton'

/**
 * « Envoyer à signer » depuis la fiche du contrat : un brouillon enregistré
 * sans envoi part d'ici quand il est prêt. Le résultat s'affiche à côté.
 */
export function EnvoyerASigner({ id, dejaEnvoye }: { id: string; dejaEnvoye: boolean }) {
  const [state, action] = useActionState<ContractResult, FormData>(envoyerContrat, {})
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!dejaEnvoye && !confirm('Envoyer ce contrat à signer ? La personne reçoit le lien par email.')) e.preventDefault()
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="contract_id" value={id} />
      <SubmitButton size="sm" variant={dejaEnvoye ? 'secondary' : 'primary'} pendingLabel="Envoi…">
        <Send size={13} />
        {dejaEnvoye ? 'Renvoyer le lien' : 'Envoyer à signer'}
      </SubmitButton>
      {state.error && <span className="text-xs text-red-700">{state.error}</span>}
      {state.success && <span className="text-xs text-emerald-700">{state.success}</span>}
    </form>
  )
}
