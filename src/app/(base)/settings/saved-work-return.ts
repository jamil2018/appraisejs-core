import prisma from '@/config/db-config'

type WorkScope = { id: string; targetProjectId: string }
const identity = { id: true } as const

async function returnToChat(where: WorkScope, href: string) {
  if (where.id === 'new') return { kind: 'chat' as const, href }
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(where.id)) return null
  const chat = await prisma.projectConversation.findFirst({ where, select: identity })
  return chat ? { kind: 'chat' as const, href } : null
}

async function returnToDraft(where: WorkScope, href: string) {
  const draft = await prisma.qualityJourneyDraft.findFirst({ where, select: identity })
  return draft ? { kind: 'draft' as const, href } : null
}

async function returnToJourney(where: WorkScope, href: string) {
  if (where.id === 'new') return { kind: 'new' as const, href }
  const journey = await prisma.qualityJourney.findFirst({ where, select: { id: true, managedWorkerProvider: true } })
  return journey ? { kind: 'journey' as const, href, journey } : null
}

const returns = {
  conversations: returnToChat,
  'quality-journeys/drafts': returnToDraft,
  'quality-journeys': returnToJourney,
}

function scopedReturnHref(value: string, pathname: string, projectId: string) {
  const url = new URL(value, 'http://appraise.local')
  const projects = url.searchParams.getAll('project')
  if (url.pathname !== pathname || projects.length !== 1 || projects[0] !== projectId) return null
  return url.pathname + url.search + url.hash
}

function parseSavedWork(value: string, projectId: string) {
  if (/[\\\u0000-\u0020]/.test(value)) return null
  const [pathname] = value.split(/[?#]/, 1)
  const match = /^\/(quality-journeys(?:\/drafts)?|conversations)\/([A-Za-z0-9._:-]{1,200})$/.exec(pathname)
  if (!match) return null
  const href = scopedReturnHref(value, pathname, projectId)
  if (!href) return null
  return { href, route: match[1] as keyof typeof returns, id: match[2] }
}

export async function resolveSavedWorkReturn(value: unknown, projectId?: string) {
  if (typeof value !== 'string' || !projectId) return null
  const target = parseSavedWork(value, projectId)
  if (!target) return null
  return returns[target.route]({ id: target.id, targetProjectId: projectId }, target.href)
}
