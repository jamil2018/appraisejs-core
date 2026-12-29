import { expect, it } from 'vitest'

import { locatorStepNames, nameLocatorsInText } from './locator-step-text'

const first = '3f0c9a52-61c3-4be0-9a0e-0d6d5f1c2a01'
const second = '3f0c9a52-61c3-4be0-9a0e-0d6d5f1c2a02'
const text = `When the user clicks ${first} then ${second}`

it('shows locator names on one line and leaves unknown IDs alone', () => {
  const names = locatorStepNames([{ id: first, name: 'Shipping\n result' }])
  expect(nameLocatorsInText(text, names)).toBe(`When the user clicks Shipping result then ${second}`)
})

it('keeps locators with the same name apart', () => {
  const locators = [
    { id: first, name: 'Submit', locatorGroupId: 'login' },
    { id: second, name: 'Submit', locatorGroupId: 'search' },
  ]
  const groups = [
    { id: 'login', name: 'Login' },
    { id: 'search', name: 'Search' },
  ]
  expect(nameLocatorsInText(text, locatorStepNames(locators, groups))).toBe(
    'When the user clicks Submit (Login) then Submit (Search)',
  )
  // Without a group to tell them apart, two different steps must not read the same.
  expect(nameLocatorsInText(text, locatorStepNames(locators))).toBe(text)
})
