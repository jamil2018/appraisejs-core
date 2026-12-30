import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import prisma from '../../src/config/db-config'

export async function checkProjectExport(page: Page, workspace: string, expected: Buffer) {
  const panel = page.getByRole('region', { name: 'Prepared source export' })
  await panel.getByRole('combobox', { name: 'Export framework' }).selectOption('playwright')
  await panel.getByText('Export to project', { exact: true }).click()
  const preview = panel.getByRole('button', { name: 'Preview project changes' })
  const file = path.join(workspace, 'appraise-tests/case-1.playwright.cjs')
  await preview.click()
  await panel.getByRole('button', { name: 'Create file', exact: true }).click()
  await expect(panel.getByRole('status')).toContainText('Added')
  expect(await readFile(file)).toEqual(expected)
  const other = path.join(workspace, 'appraise-tests/untouched.cjs')
  await writeFile(other, '// synthetic unrelated edit')
  const edited = expected.toString().replace('LOCAL-123', 'LOCAL-987') + '\n// synthetic-private-marker\n'
  expect(edited).toContain('LOCAL-987')
  await writeFile(file, edited)
  await preview.click()
  const confirm = panel.getByRole('button', { name: 'Confirm replacement' })
  await expect(confirm).toBeDisabled()
  await expect(panel).not.toContainText('synthetic-private-marker')
  await panel.getByRole('checkbox').check()
  await writeFile(file, edited + '// newer edit')
  await confirm.click()
  await expect(panel.getByRole('alert')).toBeVisible()
  expect(await readFile(file, 'utf8')).toContain('newer edit')
  await preview.click()
  await panel.getByRole('checkbox').check()
  await confirm.click()
  await expect(panel.getByRole('status')).toContainText('Replaced')
  expect(await readFile(file)).toEqual(expected)
  await preview.click()
  await panel.getByRole('button', { name: 'Record no changes' }).click()
  await expect(panel.getByRole('status')).toContainText('Unchanged')
  const events = await prisma.journeyProjectExport.findMany()
  expect(events).toHaveLength(6)
  expect(JSON.stringify(events)).not.toMatch(/synthetic-private-marker|LOCAL-987|LOCAL-123|newer edit/)
  await writeFile(file, '// later change')
  expect(await readFile(other, 'utf8')).toBe('// synthetic unrelated edit')
}

export async function checkExportReport(page: Page, project: string) {
  const closure = page.getByRole('region', { name: 'Terminal journey review' })
  await page.reload()
  // This historical pilot has verified steps but no verified criterion mapping.
  await expect(closure).toContainText('Coverage was not established')
  await closure
    .getByRole('textbox', { name: 'Risk acceptance rationale' })
    .fill('Review the unmapped requirement separately.')
  await closure.getByRole('checkbox').check()
  await closure.getByRole('button', { name: 'Accept risks and close journey' }).click()
  await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
  await page.goto('/reports?project=' + project)
  await page.getByRole('region', { name: 'Journey Reports' }).getByRole('link').first().click()
  await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
  await page.reload()
  for (const name of ['Execution history', 'Changed files'])
    await page.getByRole('region', { name, exact: true }).locator('summary').first().click()
  const exports = page.getByRole('region', { name: 'Project exports' })
  await expect(exports).toContainText('Added')
  await expect(exports).toContainText('Unchanged')
  await exports.getByText('Replaced', { exact: true }).click()
  await expect(exports).toContainText('const expected =')
  await expect(page.getByRole('region', { name: 'Execution history' })).toContainText('Passed')
  await expect(exports.getByRole('region', { name: 'Redacted file changes' }).first()).toBeVisible()
  await expect(exports).not.toContainText('later change')
  await expect(page.getByRole('region', { name: 'Result', exact: true })).toContainText('not confirmed')
  const report = page.locator('article').filter({ has: exports })
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 4500 })
    await page.evaluate(() => document.fonts.ready)
    const box = await report.boundingBox()
    await page.setViewportSize({ width, height: Math.ceil(box!.y + box!.height + 36) })
    await report.evaluate(el => {
      for (let e: HTMLElement | null = el as HTMLElement; e; e = e.parentElement) e.scrollTop = 0
      window.scrollTo(0, 0)
    })
    await expect
      .poll(() =>
        report.evaluate(el => {
          for (let e: HTMLElement | null = el as HTMLElement; e; e = e.parentElement)
            if (e.scrollTop !== 0) return false
          return scrollY === 0 && document.documentElement.scrollWidth <= innerWidth
        }),
      )
      .toBe(true)
    await page.screenshot({
      path: test.info().outputPath('Project-export-' + width + '.png'),
      fullPage: true,
      animations: 'disabled',
    })
  }
}
