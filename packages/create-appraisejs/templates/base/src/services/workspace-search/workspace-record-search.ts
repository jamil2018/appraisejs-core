import type { PrismaClient } from '@prisma/client'
import type { EntityLookup } from '@/lib/conversation/entity-command'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import prisma from '@/config/db-config'
import type { WorkspaceRequest } from '@/lib/conversation/workspace-request'
import { workspaceRecordPlural, type WorkspaceRecord } from '@/lib/conversation/workspace-records'

const orderBy = [{ updatedAt: 'desc' }, { id: 'asc' }] as const
const namedRecord = { id: true, name: true } as const
const options = { orderBy: [...orderBy], take: 8 }

const fieldFor = (match: EntityLookup['match'], query: string) =>
  match === 'contains' ? { contains: query } : { equals: query }
function namedScope(project: string, match: EntityLookup['match'], query: string) {
  return {
    targetProjectId: project,
    archivedAt: null,
    ...(match === 'id' ? { id: query } : { name: fieldFor(match, query) }),
  }
}

async function readEntity(project: string, { kind, match, query }: EntityLookup, client: PrismaClient = prisma) {
  const where = namedScope(project, match, query)
  const args = { ...options, where, select: namedRecord }
  switch (kind) {
    case 'TEST_CASE': {
      const rows = await client.testCase.findMany({
        ...options,
        where: {
          targetProjectId: project,
          archivedAt: null,
          ...(match === 'id' ? { id: query } : { title: fieldFor(match, query) }),
        },
        select: { id: true, title: true },
      })
      return rows.map(row => ({ id: row.id, name: row.title }))
    }
    case 'TEST_SUITE':
      return client.testSuite.findMany(args)
    case 'CASE_TEMPLATE':
      return client.templateTestCase.findMany(args)
    case 'MODULE':
      return client.module.findMany(args)
    case 'TAG':
      return client.tag.findMany({ ...args, where: { ...where, type: 'FILTER' } })
    case 'ENVIRONMENT':
      return client.environment.findMany(args)
    case 'LOCATOR':
      return client.locator.findMany(args)
    case 'LOCATOR_GROUP':
      return client.locatorGroup.findMany(args)
  }
}

const readers = {
  TEST_RUN: (targetProjectId: string, query: string) =>
    prisma.testRun.findMany({ ...options, where: { targetProjectId, name: { contains: query } }, select: namedRecord }),
  REPORT: (targetProjectId: string, query: string) =>
    prisma.report.findMany({
      ...options,
      where: { targetProjectId, testRun: { targetProjectId }, name: { contains: query } },
      select: namedRecord,
    }),
}

export async function searchWorkspaceRecords(targetProjectId: string, { kind, query }: WorkspaceRequest) {
  const matches =
    kind === 'TEST_RUN' || kind === 'REPORT'
      ? await readers[kind](targetProjectId, query)
      : await readEntity(targetProjectId, { kind, query, match: 'contains' })
  return matches.map((row): WorkspaceRecord => ({
    kind,
    id: row.id,
    title: row.name.trim().slice(0, 512) || 'Untitled record',
  }))
}

export async function answerWorkspaceRequest(targetProjectId: string, request: WorkspaceRequest) {
  const records = await searchWorkspaceRecords(targetProjectId, request)
  const name = workspaceRecordPlural(request.kind)
  const suffix = request.query ? ` matching “${request.query}”` : ''
  const content = records.length
    ? `Found ${records.length === options.take ? 'the 8 most recent' : records.length} ${name}${suffix} in this project.`
    : `No ${name}${suffix} in this project.`
  return { content, records }
}

export async function answerEntityLookup(targetProjectId: string, lookup: EntityLookup, client: PrismaClient = prisma) {
  const rows = await readEntity(targetProjectId, lookup, client)
  const ambiguous = rows.length > 1
  const records = rows.map((row): ConversationRecord => ({
    kind: lookup.kind,
    id: row.id,
    title: ambiguous
      ? row.name.slice(0, 512 - row.id.length - 3) + ' (' + row.id + ')'
      : row.name.trim().slice(0, 512) || 'Untitled record',
  }))
  if (!records.length)
    return {
      content: 'No matching ' + workspaceRecordPlural(lookup.kind) + ' in this project. Check the name or ID.',
      records,
    }
  const content = ambiguous
    ? 'Choose the exact record below, or narrow the request using its ID. Showing up to eight matches in this project.'
    : 'Open the matching record in this project. Review any changes in the editor and save there.'
  return { content, records }
}
