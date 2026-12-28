import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { z } from 'zod'

import { readRegistrationMarker } from '@/lib/target-project-marker'
import { canonicalJson, collaborationHash } from './canonical'
import type { CollaborationRecord } from './contracts'
import { runGit } from './git-runner'
import { readCollaborationSnapshot } from './reader'
import { buildCollaborationSnapshotFiles } from './snapshot'

const revision = z.string().regex(/^[0-9a-f]{40}$/)
const safePath = /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/
const root = 'appraise/collaboration/'
const allowed =
  /^appraise\/collaboration\/(?:manifest\.json|(?:test-cases|locators)\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json)$/
const fileLimit = 96
const byteLimit = 128 * 1024
const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right)
const treeHash = (data: Buffer) =>
  createHash('sha1')
    .update('blob ' + data.length + '\0')
    .update(data)
    .digest('hex')
const positive = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const landObservation = z
  .object({
    projectId: z.string().min(1),
    checkoutIdentity: z.string().min(1),
    bindingId: z.string().min(1),
    portableProjectId: z.string().min(1),
    accountId: positive,
    repositoryId: positive,
    pull: positive,
    repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
    head: revision,
    base: revision,
    headRef: z.string().min(1),
    baseRef: z.string().min(1),
    markerDigest: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
    branchReview: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
type LandObservation = z.infer<typeof landObservation>
export type LandProposal = {
  revision: string
  previous: string | null
  selected: 'base' | 'feature'
  kind: 'test-case' | 'locator'
  label: string
  featureLabel: string
  baseLabel: string
  validation: { snapshot: string; intent: string; changedPaths: string[]; tests: 'not-run' }
  evidence: LandObservation & {
    mergeBase: string
    baseSnapshot: string
    featureSnapshot: string
    ancestorSnapshot: string
  }
}
export class LandReviewBlocked extends Error {}

function block(message: string): never {
  throw new LandReviewBlocked(message)
}
function pathOK(value: string) {
  return (
    safePath.test(value) &&
    value.split('/').every(segment => segment !== '.' && segment !== '..' && segment.toLowerCase() !== '.git')
  )
}
async function absent(path: string) {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}
function parseEntries(lines: string, tree: boolean) {
  const entries = new Map<string, { mode: string; object: string }>()
  const names = new Set<string>()
  for (const line of lines.split('\0').filter(Boolean)) {
    const match = (
      tree ? /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/ : /^(100644|100755) ([0-9a-f]{40}) 0\t(.+)$/
    ).exec(line)
    if (entries.size >= fileLimit) block('Conflict review supports up to 96 tracked files per revision.')
    if (!match || !pathOK(match[3]) || names.has(match[3].toLowerCase()))
      block('The Git tree or index has unsupported paths, links, or entries.')
    entries.set(match[3], { mode: match[1], object: match[2] })
    names.add(match[3].toLowerCase())
  }
  return entries
}
async function entriesAt(path: string, commit: string) {
  return parseEntries(
    (await runGit(path, { kind: 'ci-review-full-tree', commit: revision.parse(commit) })).stdout,
    true,
  )
}

/** Verify bytes directly. Git status and checkout filters are unnecessary for this review. */
async function verifyCheckoutHead(path: string, head: string) {
  if ((await realpath(path)) !== path || !(await lstat(join(path, '.git'))).isDirectory())
    block('Land review requires an ordinary registered checkout without links.')
  const gitRoot = join(path, '.git')
  for (const file of ['HEAD', 'index', 'config', 'objects', 'refs']) {
    const value = join(gitRoot, file)
    if ((await realpath(value)) !== value) block('Linked Git metadata prevents an exact review.')
  }
  if (
    (await runGit(path, { kind: 'ci-review-root' })).stdout.trim() !== path ||
    (await runGit(path, { kind: 'ci-review-head' })).stdout.trim() !== head
  )
    block('The checked-out feature revision changed.')
  for (const name of [
    'shallow',
    'commondir',
    'info/grafts',
    'objects/info/alternates',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
  ]) {
    if (!(await absent(join(path, '.git', name))))
      block('Git history or an in-progress operation prevents an exact review.')
  }
}
async function verifyTrackedFile(path: string, expected: { mode: string; object: string }) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (stat.size > byteLimit) block('Conflict review supports tracked files up to 128 KiB each.')
    if (
      !stat.isFile() ||
      ((stat.mode & 0o100) !== 0) !== (expected.mode === '100755') ||
      treeHash(await handle.readFile()) !== expected.object
    )
      block('The primary checkout has uncommitted changes.')
  } finally {
    await handle.close()
  }
}
async function verifyLandCheckout(path: string, head: string, markerDigest?: string) {
  await verifyCheckoutHead(path, head)
  const tree = await entriesAt(path, head)
  const index = parseEntries((await runGit(path, { kind: 'ci-review-index' })).stdout, false)
  if (!same([...tree].sort(), [...index].sort())) block('The Git index has staged or unresolved changes.')
  const expectedDirs = new Set<string>()
  for (const file of tree.keys()) {
    for (let parent = dirname(file); parent !== '.'; parent = dirname(parent)) expectedDirs.add(parent)
  }
  const routingOnly = markerDigest && !expectedDirs.has('.appraisejs') && !tree.has('.appraisejs')
  if (routingOnly && (await readRegistrationMarker(path))?.digest !== markerDigest)
    block('Project registration changed. Recheck the registered checkout.')
  let seen = 0
  async function walk(relative: string) {
    for (const entry of await readdir(join(path, relative), { withFileTypes: true })) {
      if (!relative && entry.name === '.git') continue
      if (routingOnly && !relative && entry.name === '.appraisejs' && entry.isDirectory()) continue
      const name = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory() && expectedDirs.has(name)) {
        await walk(name)
        continue
      }
      const expected = tree.get(name)
      if (!entry.isFile() || !expected)
        block('Conflict review needs a clean checkout without extra files, ignored build output, or linked files.')
      await verifyTrackedFile(join(path, name), expected)
      seen++
    }
  }
  await walk('')
  if (seen !== tree.size) block('A tracked file is missing from the primary checkout.')
  return tree
}

type Entries = Awaited<ReturnType<typeof entriesAt>>
async function snapshot(path: string, trees: Entries, destination: string, owner: string) {
  const materialized = new Map<string, string>()
  for (const [file, { mode, object }] of trees) {
    if (!file.startsWith(root)) continue
    if (mode !== '100644') block('The test exchange contains an executable file.')
    const content = (await runGit(path, { kind: 'ci-review-blob', object })).stdout
    const bytes = Buffer.from(content)
    if (bytes.length > byteLimit || treeHash(bytes) !== object) block('The test exchange contains unsupported bytes.')
    materialized.set(file.slice(root.length), content)
  }
  await writeSnapshot(destination, materialized)
  const decoded = await readCollaborationSnapshot(destination)
  if (decoded.manifest.portableProjectId !== owner) block('The exchanged records do not belong to this project.')
  const canonical = buildCollaborationSnapshotFiles(decoded.records)
  if (!same([...canonical.files].sort(), [...materialized].sort())) block('The exchanged records are not canonical.')
  return decoded
}
async function writeSnapshot(path: string, files: Map<string, string>) {
  for (const [relative, content] of files) {
    if (!pathOK(relative)) block('The snapshot contains an unsafe path.')
    const destination = join(path, relative)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    await writeFile(destination, content, { flag: 'wx', mode: 0o600 })
  }
}

function label(record: CollaborationRecord) {
  if (record.kind === 'test-case') return record.payload.title
  if (record.kind === 'locator') return record.payload.name
  return block('This record has no supported display-label conflict.')
}
function protectedIntent(record: CollaborationRecord) {
  if (record.kind === 'test-case') {
    return { ...record, version: 0, payload: { ...record.payload, title: '' } }
  }
  if (record.kind === 'locator') {
    return { ...record, version: 0, payload: { ...record.payload, name: '' } }
  }
  return block('Only scenario titles and locator names can be proposed.')
}

async function reviewedTrees(path: string, observation: LandObservation) {
  const identity = landObservation.parse(observation)
  if (identity.headRef === identity.baseRef) block('The pull request does not have distinct feature and base branches.')
  const featureTree = await verifyLandCheckout(path, identity.head, identity.markerDigest)
  const baseTree = await entriesAt(path, identity.base)
  const mergeBase = (
    await runGit(path, { kind: 'ci-review-merge-bases', head: identity.head, base: identity.base })
  ).stdout.trim()
  if (!revision.safeParse(mergeBase).success || [identity.head, identity.base].includes(mergeBase))
    block('No single divergent merge base could be verified.')
  const ancestorTree = await entriesAt(path, mergeBase)
  const compared = new Set([...featureTree.keys(), ...baseTree.keys(), ...ancestorTree.keys()])
  const changed = [...compared].filter(
    file =>
      !same(featureTree.get(file) ?? null, ancestorTree.get(file) ?? null) ||
      !same(baseTree.get(file) ?? null, ancestorTree.get(file) ?? null),
  )
  if (changed.some(file => !allowed.test(file)))
    block('A changed path is outside the scenario and locator review scope.')
  const records = changed.filter(file => file !== root + 'manifest.json')
  if (records.length !== 1) block('This rehearsal needs exactly one disputed scenario or locator record.')
  return { identity, featureTree, baseTree, ancestorTree, mergeBase, pathName: records[0].slice(root.length) }
}

async function deriveLandReview(
  path: string,
  observation: LandObservation,
  revisionRequest?: { previous: string; choice: 'feature' },
  selection: 'base' | 'feature' = 'base',
): Promise<{ proposal: LandProposal; files: Map<string, string> }> {
  const { identity, featureTree, baseTree, ancestorTree, mergeBase, pathName } = await reviewedTrees(path, observation)
  const scratch = await mkdtemp(join(tmpdir(), 'appraise-land-data-'))
  try {
    const read = (tree: Entries, side: string) => snapshot(path, tree, join(scratch, side), identity.portableProjectId)
    const ancestor = await read(ancestorTree, 'ancestor')
    const base = await read(baseTree, 'base')
    const feature = await read(featureTree, 'feature')
    const matching = (source: typeof ancestor) => {
      const entry = source.manifest.records.find(candidate => candidate.path === pathName)
      const record = source.records.find(
        candidate => candidate.kind === entry?.kind && candidate.portableId === entry.portableId,
      )
      if (!record || record.archived) return block('The record is absent or archived in one of the reviewed revisions.')
      return record
    }
    const original = matching(ancestor)
    const left = matching(base)
    const right = matching(feature)
    if (
      !same(protectedIntent(original), protectedIntent(left)) ||
      !same(protectedIntent(original), protectedIntent(right))
    )
      block(
        'The revisions disagree on test intent or locator behavior. What expected behavior should this test verify?',
      )
    const [initial, baseLabel, featureLabel] = [label(original), label(left), label(right)]
    if (new Set([initial, baseLabel, featureLabel]).size !== 3) block('No competing display-label edits were detected.')
    const evidence = {
      ...identity,
      mergeBase,
      baseSnapshot: base.snapshotHash,
      featureSnapshot: feature.snapshotHash,
      ancestorSnapshot: ancestor.snapshotHash,
    }
    const intent = collaborationHash(protectedIntent(original))
    async function proposal(selected: 'base' | 'feature', previous: string | null) {
      const winner = selected === 'base' ? left : right
      const candidate = { ...winner, version: Math.max(original.version, left.version, right.version) + 1 }
      const collection = feature.records.map(record =>
        record.kind === candidate.kind && record.portableId === candidate.portableId ? candidate : record,
      )
      const proposed = buildCollaborationSnapshotFiles(collection)
      const baseline = buildCollaborationSnapshotFiles(feature.records)
      const diff = [...new Set([...baseline.files.keys(), ...proposed.files.keys()])]
        .filter(file => baseline.files.get(file) !== proposed.files.get(file))
        .sort()
      if (!same(diff, ['manifest.json', pathName].sort()))
        block('The proposal does not match the allowed file changes.')
      const destination = join(scratch, 'proposal-' + selected)
      await writeSnapshot(destination, proposed.files)
      const reopened = await readCollaborationSnapshot(destination)
      if (
        reopened.snapshotHash !== proposed.snapshotHash ||
        collaborationHash(protectedIntent(matching(reopened))) !== intent
      )
        block('The isolated proposal did not preserve the verified behavior.')
      if (winner.kind !== 'test-case' && winner.kind !== 'locator') return block('Unsupported record kind.')
      const validation = { snapshot: proposed.snapshotHash, intent, changedPaths: diff, tests: 'not-run' as const }
      return {
        proposal: {
          revision: collaborationHash({ evidence, selected, previous, validation }),
          previous,
          selected,
          kind: winner.kind,
          label: label(winner),
          featureLabel,
          baseLabel,
          validation,
          evidence,
        } satisfies LandProposal,
        files: proposed.files,
      }
    }
    if (!revisionRequest) return await proposal(selection, null)
    const first = await proposal('base', null)
    if (revisionRequest.choice !== 'feature' || revisionRequest.previous !== first.proposal.revision)
      block('This proposal is stale. Review the current conflict again.')
    return await proposal('feature', first.proposal.revision)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function proposeLandReview(
  path: string,
  observation: LandObservation,
  revisionRequest?: { previous: string; choice: 'feature' },
  selection: 'base' | 'feature' = 'base',
): Promise<LandProposal> {
  return (await deriveLandReview(path, observation, revisionRequest, selection)).proposal
}

/** Recompute the reviewed snapshot from Git objects before a local resolution is written. */
export async function prepareLandResolution(
  path: string,
  observation: LandObservation,
  selected: 'base' | 'feature',
  expected: Pick<LandProposal, 'revision' | 'previous' | 'validation'>,
) {
  const { proposal, files } = await deriveLandReview(path, observation, undefined, selected)
  if (
    proposal.validation.snapshot !== expected.validation.snapshot ||
    proposal.validation.intent !== expected.validation.intent ||
    !same(proposal.validation.changedPaths, expected.validation.changedPaths) ||
    proposal.evidence.head !== observation.head ||
    proposal.evidence.base !== observation.base
  )
    block('The reviewed resolution no longer matches the current pull request.')
  // Revisions after the initial proposal are lineage receipts. The materialized
  // bytes and choice are independently recomputed above; the service verifies
  // the exact durable receipt before invoking this function.
  return { proposal, files }
}
