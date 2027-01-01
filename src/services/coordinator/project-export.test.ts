import { it, expect, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { JourneyProjectExport } from '@prisma/client'
import { digestBytes, publishSingle, withOutput } from './project-export-file'
import { projectDiff } from './project-export-diff'
import { projectExport, exportHistory, exportRequest } from './project-export'

const mocks = vi.hoisted(() => ({ compile: vi.fn(), project: vi.fn(), insert: vi.fn() }))
vi.mock('@/config/db-config', () => {
  const client = { targetProject: { findUniqueOrThrow: mocks.project }, journeyProjectExport: { create: mocks.insert } }
  return { default: { ...client, $transaction: (fn: (tx: typeof client) => unknown) => fn(client) } }
})
vi.mock('./prepared-native-export', async importOriginal => ({
  ...(await importOriginal<typeof import('./prepared-native-export')>()),
  compilePreparedExport: mocks.compile,
}))

const digest = 'sha256:' + '1'.repeat(64)
const selection = {
  journeyId: 'checkout',
  targetProjectId: 'local',
  capsuleId: 'prepared',
  capsuleHash: digest,
  environmentHash: digest,
  environmentId: 'test',
  target: 'playwright' as const,
  slot: 1,
}
function approve(revision: number) {
  const source = '// untouched line\nconst expected = "synthetic-private-' + revision + '"\n'
  mocks.compile.mockResolvedValue({
    approval: {
      decisionId: 'approval-' + revision,
      decisionHash: digest,
      revision,
      portfolioRevisionId: 'portfolio-' + revision,
      scenarioRevisionId: 'scenario-' + revision,
      scenarioHash: digest,
      cycleId: 'cycle',
    },
    compiled: { source, sourceHash: digestBytes(Buffer.from(source)), planHash: digest },
  })
  return source
}
async function preview() {
  const state = await projectExport({ selection })
  if (state.kind !== 'preview') throw new Error()
  return exportRequest.parse({ selection, confirmation: state.confirmation }).confirmation
}
it('uses actual local bytes, rejects stale source or destination and keeps separate redacted receipts', async () => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-export-'))
  try {
    const rows: JourneyProjectExport[] = []
    mocks.insert.mockImplementation(({ data }) => rows.push(data))
    mocks.project.mockResolvedValue({ canonicalPath: root, kind: 'LOCAL_WORKSPACE', fingerprint: 'test' })
    const file = path.join(root, 'appraise-tests/case-1.playwright.cjs')
    const original = approve(1)
    await projectExport({ selection, confirmation: await preview() })
    expect(await readFile(file, 'utf8')).toBe(original)
    const old = await preview()
    const updated = approve(2)
    await expect(projectExport({ selection, confirmation: old })).rejects.toThrow()
    const stale = await preview()
    await writeFile(file, original + '// synthetic-private-extra\n')
    await expect(projectExport({ selection, confirmation: stale })).rejects.toThrow()
    await projectExport({ selection, confirmation: await preview() })
    expect(await readFile(file, 'utf8')).toBe(updated)
    await projectExport({ selection, confirmation: await preview() })
    await writeFile(file, '// later edit')
    const history = exportHistory(rows)
    expect(history.map(r => r?.receipt?.result)).toEqual(['Added', 'Replaced', 'Unchanged'])
    expect(history.map(r => r?.proof.approval.revision)).toEqual([1, 2, 2])
    expect(history[1]?.receipt?.diff).toMatchObject({ added: 1, removed: 2 })
    expect(history[1]?.receipt?.diff?.edits.some(e => e.line === 1)).toBe(false)
    expect(JSON.stringify(rows)).not.toMatch(/synthetic-private|untouched line|later edit/)
    expect(exportHistory(rows.slice(0, 1))[0]?.receipt).toBeNull()
    expect(exportHistory([])).toEqual([])
    rows[1].evidenceHash = 'invalid'
    expect(exportHistory(rows)[0]).toBeNull()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('keeps writing to the reviewed folder when it is swapped, and refuses a linked folder', async () => {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'appraise-export-'))
  try {
    const dest = path.join(root, 'appraise-tests')
    const source = Buffer.from('// reviewed')
    await mkdir(path.join(root, 'elsewhere'))
    await withOutput(root, 'case-1.playwright.cjs', true, async file => {
      await rename(dest, path.join(root, 'moved'))
      await symlink(path.join(root, 'elsewhere'), dest)
      await publishSingle(file!, source, null)
    })
    expect(await readdir(path.join(root, 'moved'))).toEqual(['case-1.playwright.cjs'])
    expect(await readdir(path.join(root, 'elsewhere'))).toEqual([])
    await expect(withOutput(root, 'case-1.playwright.cjs', true, async () => null)).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('bounds line evidence and withholds all custom text and literal values', () => {
  const value = projectDiff(Buffer.alloc(0), Buffer.from('const expected = "synthetic-secret"\n'.repeat(90)))
  expect(value.added).toBe(90)
  expect(value.edits).toHaveLength(60)
  expect(JSON.stringify(value)).not.toContain('synthetic-secret')
})
