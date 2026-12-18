import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile, rename, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { repositoryHead, repositorySignals } from './repository-signals'

it('includes every tracked change since the tested revision across merges, renames and reversions', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'appraise-history-')))
  let commitDate = '2026-01-01T00:00:00Z'
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_DATE: commitDate,
        GIT_COMMITTER_DATE: commitDate,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    }).trim()
  const commit = (subject: string) => {
    git('add', '.')
    git('commit', '-qm', subject)
    return git('rev-parse', 'HEAD')
  }
  try {
    git('init', '-q', '-b', 'main')
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'search.ts'), 'first')
    const baseline = commit('Search baseline')
    commitDate = '2026-01-03T00:00:00Z'
    git('checkout', '-qb', 'side')
    await writeFile(join(root, 'src', 'filters.ts'), 'new')
    const side = commit('Add search filters')
    commitDate = '2026-01-02T00:00:00Z'
    git('checkout', '-q', 'main')
    await rename(join(root, 'src', 'search.ts'), join(root, 'src', 'productSearch.ts'))
    commit('Rename product search')
    commitDate = '2026-01-04T00:00:00Z'
    git('merge', '--no-ff', '-qm', 'Merge search feature', 'side')
    commitDate = '2026-01-05T00:00:00Z'
    await writeFile(join(root, 'src', 'filters.ts'), 'temporarily changed')
    commit('Change filters')
    commitDate = '2026-01-06T00:00:00Z'
    await writeFile(join(root, 'src', 'filters.ts'), 'new')
    commit('Revert filters behavior')
    commitDate = '2026-01-07T00:00:00Z'
    git('checkout', '-q', '--orphan', 'unrelated')
    git('rm', '-qrf', '.')
    await mkdir(join(root, 'src'))
    await writeFile(join(root, 'src', 'checkout.ts'), 'new unrelated feature')
    const orphan = commit('Add checkout flow')
    commitDate = '2026-01-08T00:00:00Z'
    git('checkout', '-q', 'main')
    git('merge', '--allow-unrelated-histories', '--no-ff', '-qm', 'Merge unrelated feature', 'unrelated')
    const head = await repositoryHead(root)
    expect(head).toMatch(/^[a-f0-9]{40}$/)
    const result = await repositorySignals(root, { commit: baseline, startedAt: new Date() }, head)
    expect(result.baseline).toBe(baseline)
    const legacy = await repositorySignals(root, { commit: null, startedAt: new Date('2026-01-01T12:00:00Z') }, head)
    expect(legacy.baseline).toBe(baseline)
    expect(legacy.estimated).toBe(true)
    expect(legacy.summary).toContain('estimated')
    expect(
      (await repositorySignals(root, { commit: null, startedAt: new Date('2025-01-01T00:00:00Z') }, head)).head,
    ).toBe('')
    expect(result.estimated).toBe(false)
    expect(result.summary).toMatch(/local commits since/)
    expect(result.changes.some(change => change.commit === side && change.path === 'src/filters.ts')).toBe(true)
    expect(result.changes.some(change => change.commit === orphan && change.path === 'src/checkout.ts')).toBe(true)
    expect(result.changes.some(change => change.kind === 'D' && change.path === 'src/productSearch.ts')).toBe(false)
    expect(result.changes.some(change => change.kind === 'D' && change.path === 'src/search.ts')).toBe(true)
    expect(result.changes.some(change => change.kind === 'A' && change.path === 'src/productSearch.ts')).toBe(true)
    expect(result.changes.filter(change => change.path === 'src/filters.ts').length).toBeGreaterThan(2)
    expect(result.changes.some(change => change.terms.includes('filters'))).toBe(true)
    expect((await repositorySignals(root, { commit: 'f'.repeat(40), startedAt: new Date() }, head)).head).toBe('')
    expect((await repositorySignals(root, null, head)).changes).toEqual([])
    expect((await repositorySignals(root + '/src', { commit: baseline, startedAt: new Date() }, head)).head).toBe('')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('traces shared code through prior importers, intermediate changes and removed edges without leaking source', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'impact-fixture-')))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { NODE_ENV: 'test', PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  const put = (path: string, data: string) => writeFile(join(root, path), data)
  const commit = () => {
    git('add', '.')
    git('commit', '-qm', 'Adjust behavior')
    return git('rev-parse', 'HEAD')
  }
  try {
    git('init', '-q')
    await put('one.ts', 'export const normalize=(x:string)=>x.trim()')
    await put('two.ts', "export {normalize} from './one'")
    await put('three.ts', "import {normalize} from './two'; export const productSearch=normalize")
    await put('four.ts', "import {normalize} from './one'; export const checkout=normalize")
    await put('five.ts', 'export const settings=true')
    await put('six.ts', 'export function calculateRefund(){\n return 30\n}\nexport const unrelated=true')
    await mkdir(join(root, 'client'))
    await put('client/tsconfig.json', JSON.stringify({ compilerOptions: { paths: { 'ui/*': ['./*'] } } }))
    await put(
      'client/card.jsx',
      "import 'ui/base.css'; import rates from './rates.json'; export const Pricing = () => <div>{rates.tax}</div>",
    )
    await put('client/base.css', '.total {color:red}')
    await put('client/rates.json', '{"tax":20}')
    const base = commit()
    await put('one.ts', 'export const normalize=(x:string)=>x.toLowerCase()')
    const first = commit()
    await put('client/base.css', '.total {color:green}')
    await put('client/rates.json', '{"tax":30}')
    await put('two.ts', 'export const normalize=String')
    await put('six.ts', 'export function calculateRefund(){\n return 14\n}\nexport const unrelated=true')
    commit()
    await put('one.ts', 'export const normalize=(x:string)=>x.trim()')
    await put('secrets.ts', 'export const hiddenTestMarker=true')
    await put('seven.ts', 'export const token="syntheticMarkerForRedaction"')
    const head = commit()
    const signal = await repositorySignals(root, { commit: base, startedAt: new Date() }, head)
    const before = signal.changes.find(c => c.commit === first)?.impact
    expect(before?.evidence.get('search')?.chain).toEqual(['three.ts', 'two.ts', 'one.ts'])
    expect(before?.evidence.get('checkout')?.chain).toEqual(['four.ts', 'one.ts'])
    expect(before?.evidence.has('settings')).toBe(false)
    for (const path of ['client/base.css', 'client/rates.json']) {
      expect(signal.changes.find(c => c.path === path)?.impact?.evidence.get('pricing')?.chain).toEqual([
        'client/card.jsx',
        path,
      ])
    }
    const revert = signal.changes.find(c => c.commit === head && c.path === 'one.ts')?.impact
    expect(revert?.evidence.has('search')).toBe(false)
    expect(revert?.evidence.has('checkout')).toBe(true)
    const direct = signal.changes.find(c => c.path === 'six.ts')?.impact
    expect(direct?.evidence.get('refund')).toMatchObject({ via: 'diff', line: 2 })
    expect(direct?.evidence.has('unrelated')).toBe(false)
    expect(signal.changes.some(c => c.path === 'secrets.ts')).toBe(false)
    expect(signal.changes.find(c => c.path === 'seven.ts')?.impact).toBeUndefined()
    expect(signal.summary).toContain('Partial')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
