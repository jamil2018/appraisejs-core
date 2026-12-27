import { expect, it } from 'vitest'
import { preparationCycleId } from './prepared-native-export'

it('exports from the cycle that prepared the tests, however often they were rerun', async () => {
  const rerun = (id: string, predecessorCycleId: string) => ({
    id,
    predecessorCycleId,
    scopeJson: JSON.stringify({ rerunProposalId: 'proposal-' + id }),
  })
  const cycles = [
    { id: 'first', predecessorCycleId: null, scopeJson: '{}' },
    rerun('second', 'first'),
    rerun('third', 'second'),
    // A correction prepares its own tests, so the ones before it are out of date.
    { id: 'correction', predecessorCycleId: 'third', scopeJson: JSON.stringify({ remediation: {} }) },
    rerun('fifth', 'correction'),
  ]
  const client = {
    qualityJourneyCycle: {
      findFirst: async ({ where }: { where: { id: string } }) => cycles.find(cycle => cycle.id === where.id) ?? null,
    },
  } as unknown as Parameters<typeof preparationCycleId>[0]
  const from = (id: string) => preparationCycleId(client, 'journey', id)
  expect(await from('first')).toBe('first')
  expect(await from('third')).toBe('first')
  expect(await from('correction')).toBe('correction')
  expect(await from('fifth')).toBe('correction')
})
