import { CheckCircle2, Clock, PenLine } from 'lucide-react'
import { formatDate } from '@/lib/format'
import { EnvoyerASigner } from './EnvoyerASigner'

/** Où en est la signature, et le bouton qui va avec. */
export function ContractSignature({
  id,
  signable,
  paperSignedAt,
  sentAt,
  signedAt,
  signerName,
  reference,
}: {
  id: string
  signable: boolean
  paperSignedAt: string | null
  sentAt: string | null
  signedAt: string | null
  signerName: string | null
  reference: string | null
}) {
  if (signedAt) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
        <CheckCircle2 size={14} />
        Signé par {signerName} le {formatDate(signedAt)}
        {reference ? ` · réf. ${reference}` : ''}
      </span>
    )
  }
  // Le PDF signé déposé vaut signature : inutile de continuer à réclamer
  // celle qu'on a déjà en main, et à la compter comme manquante. Le texte
  // rangé à la création d'un contrat fait depuis un modèle, lui, n'est pas
  // signé : seul un dépôt date paper_signed_at.
  if (paperSignedAt) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
        <CheckCircle2 size={14} />
        Signé sur papier — PDF déposé le {formatDate(paperSignedAt)}
      </span>
    )
  }
  if (!signable) {
    return <span className="text-xs text-muted">Signature hors plateforme — déposez le PDF signé.</span>
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {sentAt ? (
        <span className="inline-flex items-center gap-1.5 text-xs text-amber-700">
          <Clock size={13} />
          Envoyé le {formatDate(sentAt)}, pas encore signé
        </span>
      ) : (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-navy/70">
          <PenLine size={13} />
          Brouillon — rien n’est encore parti
        </span>
      )}
      <EnvoyerASigner id={id} dejaEnvoye={Boolean(sentAt)} />
    </div>
  )
}
