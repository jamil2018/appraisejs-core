import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, JourneyProjectExport } from '@prisma/client'
import prisma from '@/config/db-config'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { qualityJourneyIdentifierSchema as id } from '@/lib/quality-journey/contracts'
import { preparedSourceRequest, compilePreparedExport } from './prepared-native-export'
import { destination, withOutput, outputFolder, publishSingle, digestBytes } from './project-export-file'
import { diffSchema, projectDiff } from './project-export-diff'

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const request = preparedSourceRequest.extend({ slot: z.number().int().min(1).max(20) })
const approval = z
  .object({
    decisionId: id,
    decisionHash: digest,
    portfolioRevisionId: id,
    revision: z.number().int().positive(),
    cycleId: id,
    scenarioRevisionId: id,
    scenarioHash: digest,
  })
  .strict()
const evidence = z
  .object({
    id: z.string().uuid(),
    time: z.string().datetime(),
    selection: request,
    approval,
    sourceHash: digest,
    planHash: digest,
    before: digest.nullable(),
    rootHash: digest,
    identity: z.array(z.number()).nullable(),
  })
  .strict()
const outcome = z
  .object({
    requestHash: digest,
    time: z.string().datetime(),
    result: z.enum(['Added', 'Replaced', 'Unchanged', 'Unverified']),
    after: digest.nullable(),
    diff: diffSchema.nullable(),
  })
  .strict()
export const exportRequest = z
  .object({
    selection: request,
    confirmation: z
      .object({
        id: z.string().uuid(),
        time: z.string().datetime(),
        reviewHash: digest,
        action: z.enum(['Added', 'Replaced', 'Unchanged']),
      })
      .strict()
      .optional(),
  })
  .strict()
type Selection = z.infer<typeof request>
type Input = z.infer<typeof exportRequest>
type Evidence = z.infer<typeof evidence>
type Outcome = z.infer<typeof outcome>
type Ticket = Pick<Evidence, 'id' | 'time'>
const filename = (s: Selection) => 'case-' + s.slot + '.' + s.target + '.cjs'
const pathFor = (s: Selection) => outputFolder + '/' + filename(s)
const change = (e: Evidence): NonNullable<Input['confirmation']>['action'] =>
  e.before === null ? 'Added' : e.before === e.sourceHash ? 'Unchanged' : 'Replaced'
function record(e: Evidence, final?: Outcome) {
  const body = final ?? e
  const { journeyId, targetProjectId } = e.selection
  return {
    id: final ? randomUUID() : e.id,
    journeyId,
    targetProjectId,
    requestId: e.id,
    phase: final ? 'RESULT' : 'REQUEST',
    evidenceJson: JSON.stringify(body),
    evidenceHash: hash(body),
  }
}

async function inspect(tx: Prisma.TransactionClient, selection: Selection, ticket: Ticket) {
  const { slot, ...input } = selection
  const project = await tx.targetProject.findUniqueOrThrow({
    where: { id: input.targetProjectId },
    select: { canonicalPath: true, kind: true, fingerprint: true },
  })
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) throw new Error('Local project required')
  const { compiled, approval } = await compilePreparedExport(tx, input)
  const root = project.canonicalPath
  const source = Buffer.from(compiled.source)
  if (source.length > 256 * 1024 || digestBytes(source) !== compiled.sourceHash) throw new Error('Unavailable source')
  const state = await withOutput(root, filename(selection), false, destination)
  const proof = evidence.parse({
    id: ticket.id,
    time: ticket.time,
    selection: { ...input, slot },
    approval,
    rootHash: hash(project),
    sourceHash: compiled.sourceHash,
    planHash: compiled.planHash,
    before: state.before,
    identity: state.identity,
  })
  const preview = {
    path: pathFor(selection),
    revision: approval.revision,
    diff: projectDiff(state.bytes, source),
    confirmation: { id: proof.id, time: proof.time, action: change(proof), reviewHash: hash(proof) },
  }
  return { proof, source, root, preview }
}

type Review = Awaited<ReturnType<typeof inspect>>
const time = () => new Date().toISOString()
async function apply(review: Review): Promise<Outcome> {
  const { proof, root, source } = review
  const requestHash = hash(proof)
  try {
    return await withOutput(root, filename(proof.selection), true, async file => {
      if (!file) throw new Error()
      const current = await destination(file)
      if (current.before !== proof.before || hash(current.identity) !== hash(proof.identity)) throw new Error()
      const result = change(proof)
      const after = result === 'Unchanged' ? current.bytes : (await publishSingle(file, source, current.before)).bytes
      return { time: time(), requestHash, result, after: digestBytes(after), diff: projectDiff(current.bytes, after) }
    })
  } catch {
    return { time: time(), requestHash, result: 'Unverified', after: null, diff: null }
  }
}

export async function projectExport({ selection, confirmation }: Input) {
  const ticket = confirmation ?? { id: randomUUID(), time: time() }
  const initial = await prisma.$transaction(tx => inspect(tx, selection, ticket))
  if (!confirmation) return { kind: 'preview' as const, ...initial.preview }
  const age = Date.now() - Date.parse(ticket.time)
  if (age < 0 || age > 600000 || hash(confirmation) !== hash(initial.preview.confirmation))
    throw new Error('Expired preview')
  // Append the confirmed request before attempting IO. A crash can leave
  // an unverified request, never an inferred successful export.
  await prisma.journeyProjectExport.create({ data: record(initial.proof) })
  return prisma.$transaction(async tx => {
    const fresh = await inspect(tx, selection, ticket)
    if (hash(fresh.proof) !== confirmation.reviewHash) throw new Error('Changed preview')
    const final = await apply(fresh)
    await tx.journeyProjectExport.create({ data: record(fresh.proof, final) })
    return { kind: 'receipt' as const, path: initial.preview.path, result: final.result, id: ticket.id }
  })
}

function readProof(row: JourneyProjectExport) {
  const proof = evidence.parse(JSON.parse(row.evidenceJson))
  if (
    proof.id !== row.id ||
    row.id !== row.requestId ||
    proof.selection.journeyId !== row.journeyId ||
    proof.selection.targetProjectId !== row.targetProjectId ||
    hash(proof) !== row.evidenceHash
  )
    throw new Error()
  return proof
}
function verifyReceipt(row: JourneyProjectExport, final: JourneyProjectExport) {
  if (
    final.journeyId !== row.journeyId ||
    final.targetProjectId !== row.targetProjectId ||
    row.requestId !== final.requestId
  )
    throw new Error()
  const receipt = outcome.parse(JSON.parse(final.evidenceJson))
  if (hash(receipt) !== final.evidenceHash || receipt.requestHash !== row.evidenceHash) throw new Error()
  return receipt
}
function readPair(row: JourneyProjectExport, final?: JourneyProjectExport) {
  const proof = readProof(row)
  const receipt = final && verifyReceipt(row, final)
  const verified = validResult(proof, receipt)
  return { proof, path: pathFor(proof.selection), receipt: verified ? receipt : null }
}
function validResult(proof: Evidence, receipt?: Outcome) {
  return receipt?.after === proof.sourceHash && receipt.result === change(proof) && receipt.diff
}
export function exportHistory(rows: JourneyProjectExport[]) {
  const results = new Map(rows.filter(r => r.phase === 'RESULT').map(r => [r.requestId, r]))
  return rows
    .filter(r => r.phase === 'REQUEST')
    .map(row => {
      try {
        return readPair(row, results.get(row.id))
      } catch {
        return null
      }
    })
}
