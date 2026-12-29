import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { prompts } from './helpers/memory-corpus'
import { fresh, inspect, plan, send, workspace } from './helpers/project-memory'
import { snapshot } from '../src/services/project-memory/ledger'
import { rankMemory } from '../src/services/project-memory/ranking'
import { eligibleForScope } from '../src/services/project-memory/types'

const origin = 'http://127.0.0.1:43817'
const golden = [
  ['/harbor', 'the boarding pass expires at sunset'],
  ['/harbor', 'Night crossings might require a guide', 'INFERENCE'],
  ['/harbor', 'Children travel free'],
  ['/field', 'the boarding pass lasts until sunrise'],
  ['/field', 'Trail maps are printed in Welsh'],
  ['/studio', 'supports SVG uploads'],
  ['/studio', 'Drafts are never indexed'],
  ['/museum', 'Café reservations open on Fridays'],
  ['/museum', 'Audio guides may need a deposit', 'INFERENCE'],
] as const
// Top-one targets include a deliberately unlinked synonym. Never let the
// retrieval probe supply text to the transport or broaden the route.
const probes: [string, number][] = [
  ['boarding passes', 0],
  ['guide', 1],
  ['Boarding pass', 3],
  ['trailMap', 4],
  ['DAM', 5],
  ['SVG uploads', 5],
  ['draft', 6],
  ['CAFÉ', 7],
  ['audio guide', 8],
  ['water taxi admission', 0],
]
async function activate(page: Page, id: string, baseURL: string) {
  await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL }])
  await page.goto(fresh(id))
}
const field = (page: Page) => page.getByRole('textbox', { name: 'Message the assistant' })
const evidence = async (page: Page) => {
  await page.getByRole('button', { name: 'Use project evidence' }).click()
  return page.getByRole('region', { name: 'Plan with project evidence' })
}

test('local commands keep Send, focus and draft without an agent', async ({ page, baseURL }) => {
  test.skip(!process.env.APPRAISE_E2E_MEMORY_OFFLINE, 'Isolated no-provider mode')
  test.setTimeout(360000)
  const id = await workspace('Quay ' + randomUUID().slice(0, 8), origin, 'Travel')
  await activate(page, id, baseURL!)
  await expect(page.getByText(/Provider setup needed for AI replies/)).toBeVisible()
  const input = field(page)
  await input.fill('/ru')
  await page.getByRole('button', { name: 'Ask agent about /runs' }).focus()
  await page.keyboard.press('Escape')
  await expect(input).toHaveValue('/ru')
  await expect(input).toBeFocused()
  await expect(page.getByRole('group', { name: 'Chat commands' })).toHaveCount(0)
  await input.fill('/runs')
  const button = page.getByRole('button', { name: 'Send message', exact: true })
  await expect(button).toBeInViewport()
  await button.click()
  await expect(page.locator('li[data-role="APPRAISE"]')).toContainText(/0 runs completed/, { timeout: 240_000 })
  await expect(page.getByRole('button', { name: 'Review captured facts' })).toHaveCount(0)
})

test('different scopes, noisy proposals and a changed ticket in reopened Chat and Journey', async ({
  page,
  baseURL,
}, info) => {
  test.skip(!!process.env.APPRAISE_E2E_MEMORY_OFFLINE)
  test.setTimeout(840000)
  const id = await workspace('Jetty ' + randomUUID().slice(0, 8), origin, 'Travel')
  console.log('Corpus project', id)
  await activate(page, id, baseURL!)
  const links: string[] = []
  for (const [i, prompt] of prompts.slice(0, 5).entries()) {
    if (i) await page.goto(fresh(id))
    await send(page, prompt, i === 4 ? 'Message received.' : 'Notes received.')
    links.push(page.url())
  }
  const db = new PrismaClient()
  const scope = { projectId: id, accountKey: 'a'.repeat(64) }
  const read = () => db.$transaction(tx => snapshot(tx, scope))
  try {
    const reads: number[] = []
    for (let i = 0; i < 9; i++) {
      const start = performance.now()
      await read()
      reads.push(Math.round(performance.now() - start))
    }
    const entries = (await read()).entries
    const missing = golden.filter(
      ([route, value, kind]) =>
        !entries.some(e => e.route === route && e.value === value && e.kind === (kind ?? 'ASSERTION')),
    )
    const extra = entries.filter(e => !golden.some(([route, value]) => e.route === route && e.value === value))
    const results = probes.map(([query, index]) => {
      const [route, value] = golden[index]
      const candidates = rankMemory(
        entries.filter(e => eligibleForScope(e, '', route)),
        query,
        true,
      )
      return {
        query,
        route,
        hit: candidates[0]?.value === value,
        top: candidates[0]?.value ?? null,
        wrongScope: candidates.filter(e => e.route !== route).length,
      }
    })
    console.log(
      'Corpus score',
      JSON.stringify({
        reads,
        missing,
        extra: extra.map(e => e.value),
        results,
        entries: entries.map(e => [e.id, e.sourceId, e.route, e.kind, e.value]),
      }),
    )
    expect(missing.map(m => m[1])).toEqual(['Children travel free'])
    // A verbatim but incidental quote is a measured false positive, never a required capability.
    expect(extra.every(e => e.value === 'I checked on Tuesday')).toBe(true)
    expect(entries.length - extra.length).toBe(8)
    expect(new Set(entries.map(e => e.id)).size).toEqual(entries.length)
    expect(new Set(entries.map(e => e.sourceId)).size).toBe(4)
    expect(entries.every(e => e.fresh && e.status === 'PROVISIONAL' && e.mode === 'UNKNOWN')).toBe(true)
    expect(results.every(r => !r.wrongScope)).toBe(true)
    expect(results.filter(r => r.hit).length).toBeGreaterThanOrEqual(9)
    expect(results.slice(0, -1).every(r => r.hit)).toBe(true)
    await page.goto(links[0])
    await page.getByRole('button', { name: 'Review captured facts' }).click()
    const captured = page.getByRole('region', { name: 'Captured facts' })
    await captured
      .getByText(/expires at sunset/)
      .locator('..')
      .getByRole('button', { name: 'Confirm assertion' })
      .click()
    await expect(captured).toContainText('ESTABLISHED')
    const prior = (await read()).entries.find(e => e.status === 'ESTABLISHED')!
    await page.goto(fresh(id))
    await send(page, prompts[5], 'Notes received.')
    const correction = page.url()
    await page.getByRole('button', { name: 'Review captured facts' }).click()
    await expect(captured).toContainText('DISPUTED')
    await page.goto(plan(id))
    const objective = page.getByRole('textbox', { name: 'What do you want to validate?' })
    await objective.fill('Check boarding pass expiry at ' + origin + '/harbor')
    const panel = await evidence(page)
    await expect(panel).toContainText('expires at noon')
    await expect(panel).not.toContainText(/sunset|sunrise/)
    await panel.screenshot({ path: info.outputPath('held.png') })
    await page.goto(correction)
    await page.getByRole('button', { name: 'Review captured facts' }).click()
    await captured.getByRole('button', { name: 'Confirm replacement' }).click()
    await expect(captured).toContainText('ESTABLISHED')
    await page.reload()
    const after = (await read()).entries
    const next = after.find(e => e.predecessor === prior.id && e.status === 'ESTABLISHED')!
    expect(next.value).toContain('noon')
    expect(after.find(e => e.id === prior.id)).toMatchObject({ fresh: false, status: 'SUPERSEDED', shareable: false })
    expect(
      rankMemory(
        after.filter(e => e.fresh),
        'Tickets',
        true,
      )[0]?.id,
    ).toBe(next.id)
    console.log('Successor', prior.id, next.id, next.sourceId)
    const local = await inspect(page)
    await local.getByRole('searchbox', { name: 'Filter memory' }).fill('Tickets')
    await expect(local.getByRole('list', { name: 'Current project memory' })).toContainText('noon')
    await page.keyboard.press('Escape')
    await page.goto(plan(id))
    await objective.fill('Check boarding pass expiry at ' + origin + '/field')
    const other = await evidence(page)
    await expect(other).toContainText('sunrise')
    await expect(other).not.toContainText(/sunset|noon/)
    const separate = await workspace('Ferry ' + randomUUID().slice(0, 8), origin, 'Travel')
    await activate(page, separate, baseURL!)
    const blank = await inspect(page)
    await expect(blank.locator('[data-memory-id]')).toHaveCount(0)
  } finally {
    await db.$disconnect()
  }
})
