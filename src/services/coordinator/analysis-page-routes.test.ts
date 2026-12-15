import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PrismaClient } from '@prisma/client'
import { expect, it } from 'vitest'
import { analysisRouteHints } from './analysis-page-routes'

it('finds local static page names without following links, guessing dynamic paths or exposing source text', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'analysis-pages-')))
  const workspace = join(root, 'workspace')
  try {
    for (const folder of ['src/app/(public)/search', 'src/app/[user]/search', 'pages/orders', 'node_modules/search']) {
      await mkdir(join(workspace, folder), { recursive: true })
      await writeFile(join(workspace, folder, 'page.tsx'), 'Private contents')
    }
    await writeFile(join(workspace, 'inventory.html'), 'Private contents')
    await writeFile(join(workspace, 'pages/orders/index.tsx'), 'Private contents')
    await mkdir(join(root, 'hidden'))
    await writeFile(join(root, 'hidden/page.tsx'), 'Private contents')
    await symlink(join(root, 'hidden'), join(workspace, 'src/app/hidden'), 'junction')
    const db = {
      targetProject: { findUnique: async () => ({ kind: 'LOCAL_WORKSPACE', canonicalPath: workspace }) },
    } as unknown as PrismaClient
    expect(await analysisRouteHints('project', 'Find inventory, orders, search and hidden', [], db)).toEqual([
      '/inventory',
      '/orders',
      '/orders/page',
      '/search',
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
