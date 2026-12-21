import { it, expect } from 'vitest'
import { journeyCodeExcerpt } from './journey-code-excerpts'

it('only returns exact step lines and registration headers present in the retained files', () => {
  const labels = ['WHEN Select an option', 'THEN Show receipt']
  const feature = Buffer.from('Feature: Checkout\n    When Select an option\n    Then Unrelated detail')
  expect(journeyCodeExcerpt('feature', feature, labels)).toBe('    When Select an option')
  const header = 'registrations["Then"](new RegExp("^Show receipt$"), async function () {'
  const binding = Buffer.from('const selectors = {}\n' + header + ' await dispatch(this, {inputs:[]}) })')
  expect(journeyCodeExcerpt('binding', binding, labels)).toBe(header)
  expect(journeyCodeExcerpt('binding', binding, [])).toBe('')
})
