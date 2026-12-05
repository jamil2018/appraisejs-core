import { describe, expect, it } from 'vitest'

import { playwrightSetupReviewHref, redirectLegacyPlaywrightSetup } from './playwright-export-links'

describe('Playwright setup review links', () => {
  it('pins the export and destination review to the same explicit project under Integrations', () => {
    expect(playwrightSetupReviewHref('project-a', 'export-id', 'checkout-id')).toBe(
      '/collaboration/export-ci/setup?export=export-id&review=checkout-id&project=project-a',
    )
  })

  it('preserves the old review scope and ambiguity for the destination page to refuse', () => {
    expect(
      redirectLegacyPlaywrightSetup({
        project: ['a', 'b'],
        export: 'export-id',
        review: 'checkout-id',
        returnTo: '/x',
      }),
    ).toBe('/collaboration/export-ci/setup?project=a&project=b&export=export-id&review=checkout-id')
  })
})
