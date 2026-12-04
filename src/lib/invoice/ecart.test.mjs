import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('./ecart.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const { aUnEcart, aVerifier, lignesDeLEcart } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
)

const controle = (expected_ht, read_ht, matches) => ({ expected_ht, read_ht, matches })

test('Agathe : 307,60 lus pour 371,00 prévus, à vérifier', () => {
  assert.equal(aVerifier({ ai_check: controle(371, 307.6, false) }), true)
})

test('sans contrôle ou lecture impossible, pas d\'écart inventé', () => {
  assert.equal(aUnEcart({ ai_check: null }), false)
  assert.equal(aUnEcart({}), false)
  assert.equal(aUnEcart({ ai_check: controle(371, null, null) }), false)
})

test('un écart validé par un administrateur n\'est plus à vérifier', () => {
  const f = { ai_check: controle(371, 307.6, false), ecart_valide_at: '2026-11-13T10:00:00Z' }
  assert.equal(aUnEcart(f), true)
  assert.equal(aVerifier(f), false)
})

test('montants égaux au centime : rien à vérifier', () => {
  assert.equal(aVerifier({ ai_check: controle(371, 371, true) }), false)
})

test('un contrôle périmé (matches vrai mais montants différents) est rattrapé', () => {
  assert.equal(aVerifier({ ai_check: controle(371, 307.6, true) }), true)
})

test('Salomé : 1 484 facturés pour 384 prévus, le coaching de 1 100 est retrouvé', () => {
  const lignes = [{ id: 'a', total_ht: 66 }, { id: 'oct', total_ht: 1100 }, { id: 'nov', total_ht: 1100 }]
  assert.deepEqual(lignesDeLEcart(lignes, 1100).map((l) => l.id), ['oct'])
})

test('écart fait de plusieurs lignes, au centime', () => {
  const lignes = [{ id: 'a', total_ht: 30 }, { id: 'b', total_ht: 50.5 }, { id: 'c', total_ht: 12 }]
  assert.deepEqual(lignesDeLEcart(lignes, 42).map((l) => l.id), ['a', 'c'])
})

test('aucune combinaison juste : on ne rattache rien', () => {
  assert.equal(lignesDeLEcart([{ total_ht: 30 }, { total_ht: 50 }], 60), null)
  assert.equal(lignesDeLEcart([], 60), null)
})
