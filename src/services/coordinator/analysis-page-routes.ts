import { opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Prisma, PrismaClient } from '@prisma/client'
import { discoveryTargetUrlSchema } from '@/lib/quality-journey/discovery-target-url'

type Db = PrismaClient | Prisma.TransactionClient
const segment = /^[a-zA-Z0-9_-]{1,64}$/
const pageFile = /^(.*)\.(?:jsx?|tsx?|mdx)$/

// Only page names under the registered workspace. Never read source, follow links,
// traverse dependencies, or turn dynamic route parameters into guessed data.
async function workspacePages(root: string) {
  const routes = new Set<string>()
  if ((await realpath(root).catch(() => null)) !== root) return routes
  const pending = [{ dir: root, kind: 'root', route: '' }]
  let entries = 0
  for (let i = 0; i < pending.length && i < 96; i++) {
    const { dir, kind, route } = pending[i]
    const directory = await opendir(dir).catch(() => null)
    if (!directory) continue
    for await (const entry of directory) {
      if (++entries > 2048) return routes
      const name = entry.name
      if (entry.isDirectory()) {
        const next = join(dir, name)
        if (kind === 'root' || kind === 'src') {
          if (name === 'app' || name === 'pages' || (kind === 'root' && name === 'src'))
            pending.push({ dir: next, kind: name, route: '' })
        } else if (kind === 'app' && /^\([\w-]+\)$/.test(name)) pending.push({ dir: next, kind, route })
        else if (
          segment.test(name) &&
          !name.startsWith('_') &&
          !['node_modules', 'api'].includes(name) &&
          route.length < 256
        )
          pending.push({ dir: next, kind, route: route + '/' + name })
      } else if (entry.isFile()) {
        const stem = pageFile.exec(name)?.[1]
        if (kind === 'app' && stem === 'page') routes.add(route || '/')
        if (kind === 'pages' && stem && segment.test(stem) && !stem.startsWith('_'))
          routes.add(stem === 'index' ? route || '/' : route + '/' + stem)
        if (kind === 'root' && /^[\w-]+\.html$/.test(name))
          routes.add(name === 'index.html' ? '/' : '/' + name.slice(0, -5))
      }
    }
  }
  return routes
}

const commonWords = new Set('the and test for check can app page should with show verify that from'.split(' '))

function searchTerms(objective: string) {
  return new Set(
    objective
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(word => word.length >= 3 && !commonWords.has(word)),
  )
}

export function matchingRoutes(objective: string, paths: Iterable<string>) {
  const terms = searchTerms(objective)
  return [...new Set(paths)]
    .filter(
      path =>
        /^\/[\w/-]+$/.test(path) &&
        !path.startsWith('//') &&
        path
          .toLowerCase()
          .split(/[\/_-]/)
          .some(part => terms.has(part)),
    )
    .sort()
}

export async function analysisRouteHints(
  targetProjectId: string,
  objective: string,
  groups: { route: string | null }[],
  db: Db,
) {
  const registered = matchingRoutes(
    objective,
    groups.map(group => group.route ?? ''),
  )
  if (registered.length) return registered
  // A feature can have a different name from its page, such as search on /explore.
  const terms = [...searchTerms(objective)].slice(0, 12)
  if (groups.length && terms.length) {
    const features = await db.locatorGroup.findMany({
      where: {
        targetProjectId,
        archivedAt: null,
        module: { targetProjectId, archivedAt: null },
        OR: terms.flatMap(term => [
          { name: { contains: term } },
          { locators: { some: { targetProjectId, archivedAt: null, name: { contains: term } } } },
        ]),
      },
      select: { route: true },
      orderBy: { id: 'asc' },
      take: 32,
    })
    const matches = [
      ...new Set(features.map(group => group.route).filter(route => /^\/(?!\/)[\w/-]*$/.test(route))),
    ].sort()
    if (matches.length) return matches
  }
  const project = await db.targetProject.findUnique({
    where: { id: targetProjectId },
    select: { kind: true, canonicalPath: true },
  })
  if (project?.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) return []
  const routes = await workspacePages(project.canonicalPath).catch(() => [])
  return matchingRoutes(objective, routes)
}

export function pageFromBrief(objective: string) {
  const urls = [...new Set(objective.match(/https?:\/\/[^\s<>"')]+/gi) ?? [])]
  if (!urls.length) return undefined
  if (urls.length > 1) return null
  return discoveryTargetUrlSchema.safeParse(urls[0].replace(/[.,]$/, '')).data ?? null
}
