import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { JourneyProjectExport, Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import { preparedSourceRequest } from '@/services/coordinator/prepared-native-export'
import { readRetainedJourneyNativePreparation } from './journey-native-source'
import {
  inspectNativeProjectPackage,
  nativeProjectPackagePath,
  publishNativeProjectPackage,
} from './native-project-export-files'

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const request = preparedSourceRequest.extend({ artifactHash: digest })
const confirmation = z.object({ id: z.string().uuid(), time: z.string().datetime(), reviewHash: digest }).strict()
export const nativeProjectExportRequest = z
  .object({ selection: request, confirmation: confirmation.optional() })
  .strict()
const proofSchema = z
  .object({
    schemaVersion: z.literal('appraise.native-project-export/v1'),
    id: z.string().uuid(),
    time: z.string().datetime(),
    selection: request,
    approval: z
      .object({
        decisionId: z.string(),
        decisionHash: digest,
        portfolioRevisionId: z.string(),
        revision: z.number().int().positive(),
        cycleId: z.string(),
        scenarioRevisionId: z.string(),
        scenarioHash: digest,
      })
      .strict(),
    path: z.string().regex(/^appraise-tests\/native-(playwright|selenium)-[a-f0-9]{64}$/),
    artifactHash: digest,
    executableHash: digest,
    planHash: digest,
    rootHash: digest,
    rootIdentity: z.tuple([z.string().regex(/^\d+$/), z.string().regex(/^\d+$/)]),
    before: digest.nullable(),
    files: z
      .array(z.object({ path: z.string().max(240), hash: digest, size: z.number().int().nonnegative() }).strict())
      .min(1)
      .max(512),
  })
  .strict()
const outcomeSchema = z
  .object({
    schemaVersion: z.literal('appraise.native-project-export-result/v1'),
    requestHash: digest,
    time: z.string().datetime(),
    result: z.enum(['Added', 'Unchanged', 'Unverified']),
    after: digest.nullable(),
  })
  .strict()
type Proof = z.infer<typeof proofSchema>
type Outcome = z.infer<typeof outcomeSchema>
type Request = z.infer<typeof request>
type Ticket = { id: string; time: string }
const now = () => new Date().toISOString()
const disposition = (proof: Proof) => (proof.before === null ? ('Added' as const) : ('Unchanged' as const))

async function inspect(tx: Prisma.TransactionClient, selection: Request, ticket: Ticket) {
  const project = await tx.targetProject.findUniqueOrThrow({
    where: { id: selection.targetProjectId },
    select: { canonicalPath: true, kind: true, fingerprint: true },
  })
  if (project.kind !== 'LOCAL_WORKSPACE' || !project.canonicalPath) throw Error('A local project is required.')
  const retained = await readRetainedJourneyNativePreparation(tx, selection)
  const { artifact, approval } = retained
  if (artifact.artifactHash !== selection.artifactHash) throw Error('Native source changed; prepare and review again.')
  const destination = await inspectNativeProjectPackage(project.canonicalPath, artifact)
  const proof = proofSchema.parse({
    schemaVersion: 'appraise.native-project-export/v1',
    ...ticket,
    selection,
    approval,
    path: nativeProjectPackagePath(artifact),
    artifactHash: artifact.artifactHash,
    executableHash: artifact.artifact.executableHash,
    planHash: artifact.artifact.planHash,
    rootHash: hash(project),
    rootIdentity: destination.rootIdentity,
    before: destination.before,
    files: artifact.artifact.files.map(({ path, hash, size }) => ({ path, hash, size })),
  })
  return {
    proof,
    artifact,
    root: project.canonicalPath,
    preview: {
      kind: 'preview' as const,
      path: proof.path,
      action: disposition(proof),
      files: proof.files,
      executableHash: proof.executableHash,
      confirmation: { ...ticket, reviewHash: hash(proof) },
    },
  }
}
function row(proof: Proof, final?: Outcome) {
  const body = final ?? proof
  return {
    id: final ? randomUUID() : proof.id,
    requestId: proof.id,
    journeyId: proof.selection.journeyId,
    targetProjectId: proof.selection.targetProjectId,
    phase: final ? 'RESULT' : 'REQUEST',
    evidenceJson: JSON.stringify(body),
    evidenceHash: hash(body),
  }
}

/** Preview and then publish the retained executable tree, never compile. The
 * new directory is content-addressed, immutable, and cannot replace edits. */
export async function nativeProjectExport(
  value: z.infer<typeof nativeProjectExportRequest>,
  client: PrismaClient = prisma,
) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1') throw Error('Native source review not enabled.')
  const { selection, confirmation } = value
  const ticket = confirmation ? { id: confirmation.id, time: confirmation.time } : { id: randomUUID(), time: now() }
  const initial = await client.$transaction(tx => inspect(tx, selection, ticket), { timeout: 30000 })
  if (!confirmation) return initial.preview
  const age = Date.now() - Date.parse(ticket.time)
  if (age < 0 || age > 600000 || hash(confirmation) !== hash(initial.preview.confirmation))
    throw Error('Review expired or destination changed.')
  await client.journeyProjectExport.create({ data: row(initial.proof) })
  return client.$transaction(
    async tx => {
      const fresh = await inspect(tx, selection, ticket)
      if (hash(fresh.proof) !== confirmation.reviewHash) throw Error('Review expired or source changed.')
      let outcome: Outcome
      try {
        const written = await publishNativeProjectPackage(
          fresh.root,
          fresh.artifact,
          fresh.proof.before,
          fresh.proof.rootIdentity,
        )
        if (written.after !== fresh.proof.executableHash || written.result !== disposition(fresh.proof))
          throw Error('Native package verification failed.')
        outcome = {
          schemaVersion: 'appraise.native-project-export-result/v1',
          requestHash: hash(fresh.proof),
          time: now(),
          result: written.result,
          after: written.after,
        }
      } catch {
        outcome = {
          schemaVersion: 'appraise.native-project-export-result/v1',
          requestHash: hash(fresh.proof),
          time: now(),
          result: 'Unverified',
          after: null,
        }
      }
      await tx.journeyProjectExport.create({ data: row(fresh.proof, outcome) })
      return { kind: 'receipt' as const, id: ticket.id, path: fresh.proof.path, result: outcome.result }
    },
    { timeout: 30000 },
  )
}

export function isNativeProjectExportRecord(entry: JourneyProjectExport) {
  try {
    return String(JSON.parse(entry.evidenceJson).schemaVersion).startsWith('appraise.native-project-export')
  } catch {
    return false
  }
}

export function nativeProjectExportHistory(rows: JourneyProjectExport[]) {
  const records = rows.filter(isNativeProjectExportRecord)
  const results = new Map(records.filter(r => r.phase === 'RESULT').map(r => [r.requestId, r]))
  return records
    .filter(r => r.phase === 'REQUEST')
    .map(record => {
      try {
        const proof = proofSchema.parse(JSON.parse(record.evidenceJson))
        if (
          proof.id !== record.id ||
          proof.id !== record.requestId ||
          proof.selection.journeyId !== record.journeyId ||
          proof.selection.targetProjectId !== record.targetProjectId ||
          proof.selection.artifactHash !== proof.artifactHash ||
          proof.path !== 'appraise-tests/native-' + proof.selection.target + '-' + proof.artifactHash.slice(7) ||
          (proof.before !== null && proof.before !== proof.executableHash) ||
          hash(proof) !== record.evidenceHash
        )
          throw Error()
        const final = results.get(record.requestId)
        if (!final) return { proof, receipt: null }
        const receipt = outcomeSchema.parse(JSON.parse(final.evidenceJson))
        if (
          final.journeyId !== record.journeyId ||
          final.targetProjectId !== record.targetProjectId ||
          receipt.requestHash !== record.evidenceHash ||
          hash(receipt) !== final.evidenceHash
        )
          throw Error()
        return {
          proof,
          receipt: receipt.after === proof.executableHash && receipt.result === disposition(proof) ? receipt : null,
        }
      } catch {
        return null
      }
    })
}
