import type { PrismaClient } from '@prisma/client'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { analysisRouteHints, matchingRoutes, pageFromBrief } from './analysis-page-routes'
import { readDiscoveryRegistries } from './quality-journey-discovery-prerequisites'

type Node = DefaultTreeAdapterTypes.Node
type Brief = { objective: string; environmentIds?: string[] }
const maximumBytes = 192 * 1024
const maximumObservedPathCharacters = 2048

// Inspect static document structure. Scripts, form values and credentials never enter the analysis prompt.
function hidden(node: DefaultTreeAdapterTypes.Element) {
  return node.attrs.some(attr => attr.name === 'hidden' || (attr.name === 'aria-hidden' && attr.value === 'true'))
}

// Keep observed records in the browser evidence for later discovery. The analyzer
// needs their source and availability, not a snapshot of mutable values.
export function analysisDataSources<
  T extends {
    controls: { name: string; role: string }[]
    examples?: { title: string; role: string }[]
  },
>(page: T) {
  const { examples, controls, ...other } = page
  if (!examples?.length) return page
  const titles = new Set(examples.map(example => example.title.toLowerCase()))
  return {
    ...other,
    controls: controls.filter(
      control =>
        !['heading', 'option', 'link', 'item'].includes(control.role) || !titles.has(control.name.toLowerCase()),
    ),
    availableRecordRoles: [...new Set(examples.map(example => example.role))],
  }
}

export function inspectPageLabels(html: string) {
  const labels: Array<{ kind: string; label: string }> = []
  const pending: Node[] = [parse(html)]
  while (pending.length && labels.length < 24) {
    const node = pending.pop()!
    if ('tagName' in node) {
      if (['script', 'style', 'template', 'noscript', 'textarea'].includes(node.tagName)) continue
      if (hidden(node)) continue
      if (['title', 'h1', 'h2', 'h3', 'label', 'button'].includes(node.tagName)) {
        const fragments: string[] = []
        const children = [...node.childNodes].reverse()
        while (children.length && fragments.length < 32) {
          const child = children.pop()!
          if ('value' in child && child.nodeName === '#text') fragments.push(child.value)
          else if (
            'tagName' in child &&
            !hidden(child) &&
            ['span', 'strong', 'em', 'b', 'i', 'small'].includes(child.tagName)
          )
            children.push(...child.childNodes.toReversed())
        }
        const label = fragments.join(' ').replace(/\s+/g, ' ').trim().slice(0, 120)
        if (label) labels.push({ kind: node.tagName, label })
      }
    }
    if ('childNodes' in node) pending.push(...node.childNodes.toReversed())
  }
  return labels
}

async function inspectDocument(url: URL) {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
    headers: { Accept: 'text/html' },
  })
  const reader = response.body?.getReader()
  try {
    if (!reader || !response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') ?? ''))
      return { path: url.pathname.slice(0, maximumObservedPathCharacters), observed: false, status: response.status }
    const parts: Uint8Array[] = []
    let size = 0
    while (size < maximumBytes) {
      const chunk = await reader.read()
      if (chunk.done) break
      const part = chunk.value.subarray(0, maximumBytes - size)
      size += part.length
      parts.push(part)
    }
    return {
      path: url.pathname.slice(0, maximumObservedPathCharacters),
      observed: true,
      labels: inspectPageLabels(Buffer.concat(parts).toString('utf8')),
    }
  } finally {
    await reader?.cancel()
  }
}

export async function readAnalysisPageEvidence(
  input: { journeyId: string; targetProjectId: string; requirement: Brief; projectOnly?: boolean },
  client: PrismaClient,
  onInspect?: (path: string) => Promise<void>,
) {
  const registry = await readDiscoveryRegistries(input.targetProjectId, client)
  const eligible = registry.environments.filter(
    env => !input.requirement.environmentIds?.length || input.requirement.environmentIds.includes(env.id),
  )
  const environmentCount = eligible.length
  if (eligible.length !== 1)
    return { status: eligible.length ? 'AMBIGUOUS_TARGET' : 'NO_TARGET', environmentCount, pages: [] }
  const target = URL.parse(eligible[0]!.baseUrl)
  if (
    !target ||
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  )
    return { status: 'INVALID_TARGET', environmentCount, pages: [] }

  const objective = input.requirement.objective
  const explicit = pageFromBrief(objective)
  const paths = matchingRoutes(
    objective,
    registry.locatorGroups.map(group => group.route),
  )
  if (input.projectOnly) {
    const hints =
      explicit === undefined
        ? await analysisRouteHints(input.targetProjectId, objective, registry.locatorGroups, client)
        : []
    return {
      status: 'AWAITING_CHARTER_APPROVAL',
      environmentCount,
      basePath: target.pathname.slice(0, maximumObservedPathCharacters),
      candidatePaths: hints.filter(path => path.length <= 512).slice(0, 6),
      pages: [],
    }
  }
  const urls = [target]
  for (const path of paths) {
    if (!path || !path.startsWith('/') || path === target.pathname) continue
    const url = URL.parse(path, target)
    if (url && url.origin === target.origin && url.pathname === path && !url.search && !url.hash) urls.push(url)
    if (urls.length === 3) break
  }
  await onInspect?.((urls[1] ?? target).pathname.slice(0, maximumObservedPathCharacters))
  const pages = await Promise.all(
    urls.map(async url => {
      try {
        return await inspectDocument(url)
      } catch {
        return { path: url.pathname.slice(0, maximumObservedPathCharacters), observed: false }
      }
    }),
  )
  return { status: 'INSPECTION_FINISHED', environmentCount, pages }
}
