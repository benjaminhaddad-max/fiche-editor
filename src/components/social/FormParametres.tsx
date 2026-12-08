'use client'

import { useActionState } from 'react'
import { enregistrerParametres, type Resultat } from '@/app/(app)/social/actions'
import { Input } from '@/components/ui/Field'
import { Card } from '@/components/ui/Page'
import { SubmitButton } from '@/components/ui/SubmitButton'
import type { Moment } from '@/lib/social/calendrier'
import type { ParametresSocial } from '@/lib/social/parametres'
import { VARIABLES } from '@/lib/social/types'

function ChampMoment({ id, label, m, aide }: { id: string; label: string; m: Moment; aide?: string }) {
  return (
    <div className="grid grid-cols-[1fr_5rem_5rem] items-end gap-2">
      <div className="pb-2 text-sm text-navy">
        {label}
        {aide && <p className="text-xs text-muted">{aide}</p>}
      </div>
      <Input id={`${id}_jour`} name={`${id}_jour`} type="number" min="1" max="31" label="Jour" defaultValue={m.jour} required />
      <Input id={`${id}_heure`} name={`${id}_heure`} type="number" min="0" max="24" label="Heure" defaultValue={m.heure} required />
    </div>
  )
}

function ChampJour({ id, label, jour, aide }: { id: string; label: string; jour: number; aide?: string }) {
  return (
    <div className="grid grid-cols-[1fr_5rem_5rem] items-end gap-2">
      <div className="pb-2 text-sm text-navy">
        {label}
        {aide && <p className="text-xs text-muted">{aide}</p>}
      </div>
      <Input id={id} name={id} type="number" min="1" max="31" label="Jour" defaultValue={jour} required />
    </div>
  )
}

/**
 * Tout ce qui se règle sans redéploiement : le calendrier, la
 * correspondance variable → code Silae, Net Paye, l'équipe paie.
 */
export function FormParametres({ p, admin }: { p: ParametresSocial; admin: boolean }) {
  const [r, action] = useActionState<Resultat, FormData>(enregistrerParametres, {})
  const f = p.calendrier.fixes
  return (
    <form action={action} className="flex flex-col gap-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="font-semibold text-navy">Calendrier de la paie</h2>
          <p className="-mt-1 text-xs text-muted">Le même pour tout le monde : fixes, alternants et vacataires.</p>
          <ChampMoment id="f_ouverture" label="Demande des éléments" m={f.ouverture} aide="email et SMS" />
          <ChampMoment id="f_relance" label="Relance des non-répondants" m={f.relance} />
          <ChampMoment id="f_derniere" label="Dernière relance" m={f.derniereRelance} />
          <ChampMoment id="f_cloture" label="Clôture de la saisie" m={f.cloture} aide="24 h = minuit ; alerte à l’équipe paie" />
          <ChampMoment id="f_validation" label="Validation par l’équipe paie" m={f.validation} />
          <ChampMoment id="f_envoi" label="Envoi à Net Paye" m={f.envoi} aide="sur clic, après validation" />
          <ChampJour id="f_limite" label="Limite de réception chez Net Paye" jour={f.limiteNetPaye} aide="si le jour tombe un week-end ou un férié : jour ouvré précédent" />
          <ChampJour id="f_versement" label="Versement des salaires" jour={f.versement} aide="31 = dernier jour du mois" />
        </Card>
        <Card className="flex flex-col gap-3 p-5">
          <h2 className="font-semibold text-navy">Comment ça se lit</h2>
          <p className="text-sm text-navy/80">
            Exemple pour novembre : la demande part le 25 novembre, chacun répond jusqu’au 26 au soir, vous validez le 27 et
            envoyez à Net Paye, et tout le monde est payé le 30 novembre. C’est la paie de novembre pour tous, vacataires
            compris : leurs missions de novembre partent avec la paie de novembre.
          </p>
          <p className="text-xs text-muted">
            Une date qui tombe un week-end ou un jour férié est avancée au jour ouvré précédent.
          </p>
          <div className="mt-2 flex flex-wrap gap-5 text-sm text-navy">
            <label className="flex items-center gap-2">
              <input type="checkbox" name="email" defaultChecked={p.calendrier.email} className="h-4 w-4 accent-navy" />
              Demandes et relances par email
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" name="sms" defaultChecked={p.calendrier.sms} className="h-4 w-4 accent-navy" />
              … et par SMS
            </label>
          </div>
          <p className="text-xs text-muted">Le SMS part au téléphone de la fiche du salarié (Espace Social → Salariés).</p>
        </Card>
      </div>

      <Card className="p-5">
        <h3 className="text-sm font-semibold text-navy">Décompte des jours de congé et d’arrêt</h3>
        <p className="mb-2 text-xs text-muted">
          Le salarié ne saisit que les dates : le nombre de jours est calculé selon cette règle, jours fériés exclus.
        </p>
        <div className="flex flex-wrap gap-5 text-sm text-navy">
          <label className="flex items-center gap-2">
            <input type="radio" name="jours_conge" value="ouvres" defaultChecked={p.calendrier.joursConge !== 'ouvrables'} className="h-4 w-4 accent-navy" />
            Jours ouvrés (lundi → vendredi)
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="jours_conge" value="ouvrables" defaultChecked={p.calendrier.joursConge === 'ouvrables'} className="h-4 w-4 accent-navy" />
            Jours ouvrables (lundi → samedi)
          </label>
        </div>
        <p className="mt-2 text-xs text-muted">Exemple : du vendredi 27 au lundi 30 novembre → 2 jours ouvrés, 3 jours ouvrables.</p>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-navy">Correspondance variable → code Silae</h2>
        <p className="mb-4 mt-1 text-xs text-muted">
          Un code vide reste vide dans le fichier, et l’envoi le signale. Codes d’absence déjà transmis par Net Paye : congés payés 300,
          congé sans solde 632, maladie non professionnelle 100.
        </p>
        <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {VARIABLES.map((x) => (
            <div key={x.cle} className="grid grid-cols-[1fr_7rem] items-end gap-2">
              <div className="pb-2 text-sm text-navy">
                {x.libelle}
                <p className="text-xs text-muted">Valeur : {x.valeur}</p>
              </div>
              <Input id={`code_${x.cle}`} name={`code_${x.cle}`} label="Code" defaultValue={p.codes[x.cle]} placeholder="à obtenir" />
            </div>
          ))}
        </div>
      </Card>

      <Card className="p-5">
        <h2 className="font-semibold text-navy">Vacataires : du net au brut</h2>
        <p className="mb-4 mt-1 text-xs text-muted">
          Le net versé ne change pas : c’est celui de la plateforme (montant convenu, abattement retiré). Avec un taux réglé,
          Net Paye reçoit une quantité × un taux brut calculés depuis ce net, qui le redonnent au centime
          (net = brut × (1 − taux)), et un relevé à signer par vacataire. Ce taux est à obtenir de Net Paye : seul Silae le
          connaît. Vide : le net part tel quel et Silae reconstitue le brut.
        </p>
        <div className="max-w-xs">
          <Input
            id="vacataire_taux_cotisations"
            name="vacataire_taux_cotisations"
            label="Taux de cotisations salariales (%)"
            type="text"
            inputMode="decimal"
            defaultValue={p.tauxCotisationsVacataires == null ? '' : String(p.tauxCotisationsVacataires).replace('.', ',')}
            placeholder="à obtenir de Net Paye"
          />
        </div>
      </Card>

      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <h2 className="font-semibold text-navy sm:col-span-2">Net Paye et équipe paie</h2>
        <Input id="netpaye_nom" name="netpaye_nom" label="Interlocuteur Net Paye" defaultValue={p.netpayeNom} />
        <Input id="netpaye_email" name="netpaye_email" label="Adresses qui reçoivent le fichier" defaultValue={p.netpayeEmail} hint="Une ou plusieurs adresses séparées par une virgule. Vide : l’envoi est désactivé." />
        <div className="sm:col-span-2">
          <Input
            id="equipe"
            name="equipe"
            label="Équipe paie (adresses, séparées par des virgules)"
            defaultValue={p.equipe.join(', ')}
            disabled={!admin}
            hint={admin ? 'Ces personnes ouvrent l’Espace Social et reçoivent l’alerte de clôture. Les administrateurs y ont toujours accès.' : 'Modifiable par un administrateur.'}
          />
        </div>
      </Card>

      {r.error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{r.error}</p>}
      {r.success && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{r.success}</p>}
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Enregistrement…">Enregistrer les paramètres</SubmitButton>
      </div>
    </form>
  )
}
