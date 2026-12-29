import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { historical } from './workers.mjs'

// Follow the unowned legacy Journey operator path. Stop before managed dispatch.
export async function recovery({ url, target, db, read, record, mark }) {
  const {
    journey: { journeyId },
  } = await historical(db, target)
  const scope = { target, journeyId }
  const state = () => read('quality_journey_get', scope)
  const before = await state()
  assert.equal(before.journey.hostingMode, 'EXTERNAL_LEGACY')
  assert.equal(before.journey.currentCoordinatorSessionId, null)
  assert.equal(before.workItems.length, 0)
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ baseURL: url })
    page.setDefaultTimeout(60000)
    const button = name => page.getByRole('button', { name, exact: true })
    mark('pause unused Journey')
    await page.goto('/quality-journeys/' + journeyId + '?project=' + target)
    await button('Pause').click()
    await button('Resume').waitFor()
    const paused = await state()
    assert.equal(paused.journey.status, 'PAUSED')
    assert.equal(paused.blockers.length, 0)
    mark('reload and resume')
    await page.reload()
    await button('Resume').click()
    await button('Pause').waitFor()
    const resumed = await state()
    assert.equal(resumed.journey.status, 'ACTIVE')
    assert.equal(resumed.journey.stateHash, before.journey.stateHash)
    assert.equal(resumed.journey.version, before.journey.version + 2)
    record('pause and resume', { journeyId, version: resumed.journey.version, stage: resumed.journey.stage })
    mark('pause before migration')
    await button('Pause').click()
    const migrate = button('Migrate to AppraiseJS management')
    await migrate.waitFor()
    const checkpoint = await state()
    assert.equal(checkpoint.journey.status, 'PAUSED')
    assert.equal(checkpoint.journey.currentCoordinatorSessionId, null)
    assert.equal(checkpoint.workItems.length, 0)
    mark('migrate unused Journey')
    await migrate.click()
    await page.getByRole('region', { name: 'Managed hosting ownership' }).waitFor({ state: 'hidden' })
    await button('Resume').waitFor()
    const after = await state()
    assert.equal(after.journey.status, 'PAUSED')
    assert.equal(after.journey.hostingMode, 'APP_SERVER_LOCAL_V1')
    assert(after.journey.currentCoordinatorSessionId)
    assert(after.journey.ownershipVersion > checkpoint.journey.ownershipVersion)
    assert.equal(after.journey.activeRevisionIds.journey, before.journey.activeRevisionIds.journey)
    assert.equal(after.journey.journeyId, journeyId)
    assert.equal(after.workItems.length, 0)
    record('migrated while paused', {
      journeyId,
      revision: after.journey.activeRevisionIds.journey,
      hostingMode: after.journey.hostingMode,
      ownershipVersion: after.journey.ownershipVersion,
      status: after.journey.status,
    })
  } finally {
    await browser.close()
  }
}
