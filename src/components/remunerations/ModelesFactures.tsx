import { Download } from 'lucide-react'
import { Card } from '@/components/ui/Page'
import { MODELES, type ModeleFacture } from '@/lib/invoice/modeles'

/**
 * Les modèles à remettre aux intervenants qui facturent en dehors de la
 * plateforme (Nolwenn, 01/12/2026). Le PDF se génère à la demande, avec la
 * société de la marque active comme destinataire.
 */
export function ModelesFactures() {
  return (
    <Card className="mb-6 p-5">
      <h2 className="font-display text-lg text-navy">Modèles de factures</h2>
      <p className="mt-1 text-xs text-navy/60">
        À envoyer à un intervenant qui n’a pas de compte : il remplace les champs entre crochets et le montant
        d’exemple, puis vous renvoie sa facture.
      </p>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {(Object.keys(MODELES) as ModeleFacture[]).map((cle) => (
          <li key={cle}>
            <a
              href={`/api/modeles/${cle}`}
              className="flex items-start gap-3 rounded-lg border border-line p-3 text-sm hover:border-navy/40 hover:bg-cream-muted"
            >
              <Download className="mt-0.5 h-4 w-4 shrink-0 text-navy" aria-hidden />
              <span>
                <span className="block font-medium text-navy">{MODELES[cle].titre}</span>
                <span className="block text-xs text-navy/60">{MODELES[cle].detail}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </Card>
  )
}
