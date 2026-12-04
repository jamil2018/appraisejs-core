import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'

const require = createRequire(import.meta.url)

function declaredLocatorId(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && Object.keys(value).length === 1 && Object.hasOwn(value, 'id')) {
    return value.id
  }
}

export function invocationCensus(db, projectId) {
  let contracts
  try {
    contracts = require('../../packages/cucumber-runtime/dist/step-definitions/contracts.js')
  } catch {
    // A source-only checkout has no reviewed executable parser.
  }
  const definitionRow = db.prepare(`
    SELECT d.definitionHash, d.executionHash,
      CASE WHEN length(CAST(d.definitionJson AS BLOB)) <= 65536 THEN d.definitionJson END AS definitionJson,
      b.bindingHash, b.kind AS bindingKind,
      CASE WHEN length(CAST(b.bindingJson AS BLOB)) <= 65536 THEN b.bindingJson END AS bindingJson,
      r.receiptHash, r.registryManifestHash, r.conformanceRunId, r.reviewAuthority,
      CASE WHEN length(CAST(r.receiptJson AS BLOB)) <= 65536 THEN r.receiptJson END AS receiptJson
    FROM StepDefinition d
    LEFT JOIN StepExecutionBinding b ON b.stepId=d.id AND b.stepVersion=d.version
    LEFT JOIN StepPublicationReceipt r ON r.stepId=d.id AND r.stepVersion=d.version
    WHERE d.id = ? AND d.version = ?
  `)
  const locator = db.prepare(`
    SELECT 1 FROM Locator l JOIN LocatorGroup g ON g.id=l.locatorGroupId JOIN Module m ON m.id=g.moduleId
    WHERE l.id=? AND l.targetProjectId=? AND g.targetProjectId=l.targetProjectId AND m.targetProjectId=l.targetProjectId
      AND l.archivedAt IS NULL AND g.archivedAt IS NULL AND m.archivedAt IS NULL
  `)
  const counts = {
    exact: 0,
    scopedLocators: 0,
    unresolvedLocators: 0,
    missingDefinition: 0,
    invalid: 0,
    parserUnavailable: 0,
    unresolvedRuntimeInputs: 0,
    bindingMetadataMatched: 0,
    bindingMetadataMissing: 0,
    bindingUnclassified: 0,
  }
  return {
    counts,
    inspect(raw) {
      if (!contracts) {
        counts.parserUnavailable++
        return
      }
      try {
        const invocation = contracts.stepInvocationSchema.parse(raw)
        const row = definitionRow.get(invocation.step.id, invocation.step.version)
        if (!row) {
          counts.missingDefinition++
          return
        }
        const definition = contracts.stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
        const hashes = contracts.computeStepDefinitionHashes(definition)
        if (
          definition.identity.id !== invocation.step.id ||
          definition.identity.version !== invocation.step.version ||
          contracts.computeStepReferenceHash(definition) !== invocation.step.definitionHash ||
          row.definitionHash !== hashes.definitionHash ||
          row.executionHash !== hashes.executionHash
        ) {
          counts.invalid++
          return
        }
        const inputs = contracts.validateStepInvocationInputs(definition, invocation.inputs)
        if (!row.bindingHash || !row.receiptHash) counts.bindingMetadataMissing++
        else {
          const receipt = contracts.stepPublicationReceiptSchema.parse(JSON.parse(row.receiptJson))
          const expected = {
            step: { id: definition.identity.id, version: definition.identity.version },
            ...hashes,
            registryManifestHash: row.registryManifestHash,
            executableReadiness: contracts.computeStepExecutableReadiness(
              definition,
              row.registryManifestHash,
              row.conformanceRunId,
            ),
            conformanceRunId: row.conformanceRunId,
            reviewAuthority: row.reviewAuthority,
            publishedAt: receipt.publishedAt,
          }
          if (
            row.bindingKind !== definition.execution.kind.replace('-', '_') ||
            row.bindingHash !== hashes.executionHash ||
            contracts.stepDefinitionContentHash(JSON.parse(row.bindingJson)) !== hashes.executionHash ||
            contracts.stepDefinitionContentHash(receipt) !== row.receiptHash ||
            !isDeepStrictEqual(receipt, expected)
          )
            throw new Error('Inconsistent retained binding')
          counts.bindingMetadataMatched++
        }
        counts.exact++
        for (const { name, type } of definition.inputs) {
          const value = inputs[name]
          if (value === undefined) continue
          if (type === 'locator') {
            const id = declaredLocatorId(value)
            if (typeof id !== 'string' || !id.length || id.length > 256) counts.unresolvedRuntimeInputs++
            else if (locator.get(id, projectId)) counts.scopedLocators++
            else counts.unresolvedLocators++
          } else if ((value !== null && typeof value === 'object') || !['string', 'number', 'boolean'].includes(type)) {
            counts.unresolvedRuntimeInputs++
          }
        }
        // Stored definition seals establish identity. Installer/registry and runtime binding custody remain open.
        counts.bindingUnclassified++
      } catch {
        counts.invalid++
      }
    },
    status() {
      if (counts.invalid || counts.missingDefinition || counts.unresolvedLocators || counts.parserUnavailable)
        return 'unsupported'
      return counts.unresolvedRuntimeInputs || counts.bindingUnclassified ? 'not_yet_inventoried' : 'verified'
    },
  }
}
